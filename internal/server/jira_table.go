package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"sort"
	"strings"

	"github.com/fullsend-ai/orgpulse/internal/authz"
	"github.com/fullsend-ai/orgpulse/internal/database"
	"github.com/fullsend-ai/orgpulse/internal/netguard"
)

const (
	jiraTableConfigRequired = "jira-table dashboard config.tabs is required"
	maxJiraTableTabs        = 12
	maxJiraTableFields      = 20
	maxJiraTableVariables   = 50
	maxJiraTableResponse    = 4 << 20
)

var (
	jiraTableIDPattern       = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	jiraTableVariablePattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]*$`)
	jiraTableFieldPattern    = regexp.MustCompile(`^(key|fields\.[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)$`)
	jiraTableTemplatePattern = regexp.MustCompile(`\{\{([A-Za-z][A-Za-z0-9_]*)\}\}`)
)

type jiraTableDashboardConfig struct {
	Variables map[string]string `json:"variables,omitempty"`
	Tabs      []jiraTableTab    `json:"tabs"`
}

type jiraTableTab struct {
	ID     string           `json:"id"`
	Name   string           `json:"name"`
	JQL    string           `json:"jql"`
	Fields []jiraTableField `json:"fields"`
	Sort   *jiraTableSort   `json:"sort,omitempty"`
}

type jiraTableField struct {
	Field    string          `json:"field"`
	Label    string          `json:"label"`
	CellType string          `json:"cell_type,omitempty"`
	Format   string          `json:"format,omitempty"`
	Sortable bool            `json:"sortable,omitempty"`
	Knots    []jiraTableKnot `json:"knots,omitempty"`
}

type jiraTableKnot struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type jiraTableSort struct {
	Field     string `json:"field"`
	Direction string `json:"direction"`
}

func validateJiraTableDashboardConfig(raw json.RawMessage) string {
	var config jiraTableDashboardConfig
	if err := json.Unmarshal(raw, &config); err != nil {
		return "jira-table dashboard config must be an object"
	}
	if len(config.Tabs) == 0 {
		return jiraTableConfigRequired
	}
	if len(config.Tabs) > maxJiraTableTabs {
		return fmt.Sprintf("jira-table dashboard supports at most %d tabs", maxJiraTableTabs)
	}
	if len(config.Variables) > maxJiraTableVariables {
		return fmt.Sprintf("jira-table dashboard supports at most %d variables", maxJiraTableVariables)
	}
	for key, value := range config.Variables {
		if !jiraTableVariablePattern.MatchString(key) || strings.TrimSpace(value) == "" {
			return "jira-table variables must have non-empty identifier keys and values"
		}
	}
	seenTabs := map[string]bool{}
	for _, tab := range config.Tabs {
		if !jiraTableIDPattern.MatchString(tab.ID) || strings.TrimSpace(tab.Name) == "" || strings.TrimSpace(tab.JQL) == "" {
			return "each jira-table tab requires id, name, and jql"
		}
		if seenTabs[tab.ID] {
			return "jira-table tab ids must be unique"
		}
		seenTabs[tab.ID] = true
		for _, match := range jiraTableTemplatePattern.FindAllStringSubmatch(tab.JQL, -1) {
			if _, ok := config.Variables[match[1]]; !ok {
				return fmt.Sprintf("jira-table tab %q references undefined variable %q", tab.ID, match[1])
			}
		}
		if len(tab.Fields) == 0 || len(tab.Fields) > maxJiraTableFields {
			return fmt.Sprintf("jira-table tab %q must have between 1 and %d fields", tab.ID, maxJiraTableFields)
		}
		seenLabels := map[string]bool{}
		fieldsByName := map[string]jiraTableField{}
		for _, field := range tab.Fields {
			if !jiraTableFieldPattern.MatchString(field.Field) || strings.TrimSpace(field.Label) == "" {
				return fmt.Sprintf("jira-table tab %q fields require field and label", tab.ID)
			}
			if seenLabels[field.Label] {
				return fmt.Sprintf("jira-table tab %q field labels must be unique", tab.ID)
			}
			seenLabels[field.Label] = true
			fieldsByName[field.Field] = field
			if field.CellType != "" && field.CellType != "text" && field.CellType != "link" && field.CellType != "knots" && field.CellType != "progress" {
				return fmt.Sprintf("jira-table tab %q field %q has unsupported cell_type", tab.ID, field.Label)
			}
			if field.CellType == "knots" && len(field.Knots) == 0 {
				return fmt.Sprintf("jira-table tab %q field %q requires knots", tab.ID, field.Label)
			}
			seenKnotValues := map[string]bool{}
			for _, knot := range field.Knots {
				if strings.TrimSpace(knot.Value) == "" || strings.TrimSpace(knot.Label) == "" || seenKnotValues[knot.Value] {
					return fmt.Sprintf("jira-table tab %q field %q has invalid knots", tab.ID, field.Label)
				}
				seenKnotValues[knot.Value] = true
			}
			if field.Format != "" && !isJiraTableFormat(field.Format) {
				return fmt.Sprintf("jira-table tab %q field %q has unsupported format", tab.ID, field.Label)
			}
		}
		if tab.Sort != nil {
			field, ok := fieldsByName[tab.Sort.Field]
			if !ok || !field.Sortable || (tab.Sort.Direction != "asc" && tab.Sort.Direction != "desc") {
				return fmt.Sprintf("jira-table tab %q has invalid sort configuration", tab.ID)
			}
		}
	}
	return ""
}

func isJiraTableFormat(value string) bool {
	return value == "emphasis" || value == "muted" || value == "success" || value == "warning" || value == "danger"
}

func jiraTableDataHandler(store database.ConfigStore, outbound outboundConfig) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		dashboardID, err := pathInt64(r, "id")
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid dashboard id")
			return
		}
		dashboard, err := store.GetDashboardRow(r.Context(), dashboardID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "database error")
			return
		}
		if dashboard == nil || dashboard.Type != "jira-table" {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		if !visible(w, r, func(g authz.Grant) bool {
			return canReadOwner(g, dashboard.OwnerType, dashboard.OwnerID)
		}) {
			return
		}
		var config jiraTableDashboardConfig
		if err := json.Unmarshal(dashboard.Config, &config); err != nil {
			writeError(w, http.StatusInternalServerError, "invalid jira-table dashboard configuration")
			return
		}
		tab, ok := jiraTableTabByID(config.Tabs, r.PathValue("tab"))
		if !ok {
			writeError(w, http.StatusNotFound, "jira-table tab not found")
			return
		}
		ident, ok := identityFromContext(r.Context())
		if !ok {
			writeError(w, http.StatusUnauthorized, "authentication required")
			return
		}
		conn, err := personalConnection(r.Context(), store, ident.Email, "jira")
		if err != nil {
			if errors.Is(err, errPersonalTokenNotConfigured) {
				writeError(w, http.StatusPreconditionFailed, "configure a personal Jira token in Settings to use this dashboard")
			} else {
				slog.Error("jira-table: read personal Jira token", "dashboard_id", dashboardID, "error", err)
				writeError(w, http.StatusInternalServerError, "database error")
			}
			return
		}
		if err := netguard.ValidateURL(conn.endpoint, outbound.AllowPrivate); err != nil {
			writeError(w, http.StatusBadRequest, "invalid personal Jira endpoint")
			return
		}
		issues, truncated, err := queryJiraTable(r.Context(), extHTTPClient(outbound), conn, replaceJiraTableVariables(tab.JQL, config.Variables), tab.Fields)
		if err != nil {
			slog.Warn("jira-table: query failed", "dashboard_id", dashboardID, "tab", tab.ID, "error", err)
			writeError(w, http.StatusBadGateway, "Jira query failed")
			return
		}
		writeJSON(w, http.StatusOK, jiraTableResponse(tab, jiraBaseURL(conn.endpoint), issues, truncated))
	}
}

func jiraTableTabByID(tabs []jiraTableTab, id string) (jiraTableTab, bool) {
	for _, tab := range tabs {
		if tab.ID == id {
			return tab, true
		}
	}
	return jiraTableTab{}, false
}

func replaceJiraTableVariables(jql string, variables map[string]string) string {
	return jiraTableTemplatePattern.ReplaceAllStringFunc(jql, func(match string) string {
		key := jiraTableTemplatePattern.FindStringSubmatch(match)[1]
		return variables[key]
	})
}

func queryJiraTable(ctx context.Context, client *http.Client, conn sourceConn, jql string, fields []jiraTableField) ([]map[string]any, bool, error) {
	client.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}
	requestedFields := jiraTableRequestedFields(fields)
	body, err := json.Marshal(map[string]any{
		"jql":        jql,
		"maxResults": 100,
		"fields":     requestedFields,
	})
	if err != nil {
		return nil, false, fmt.Errorf("encode Jira request: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, jiraBaseURL(conn.endpoint)+"/rest/api/3/search/jql", bytes.NewReader(body))
	if err != nil {
		return nil, false, fmt.Errorf("build Jira request: %w", err)
	}
	req.SetBasicAuth(conn.username, conn.token)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Content-Type", "application/json")
	response, err := client.Do(req)
	if err != nil {
		return nil, false, fmt.Errorf("request Jira: %w", err)
	}
	defer response.Body.Close()
	bodyBytes, err := io.ReadAll(io.LimitReader(response.Body, maxJiraTableResponse+1))
	if err != nil {
		return nil, false, fmt.Errorf("read Jira response: %w", err)
	}
	if len(bodyBytes) > maxJiraTableResponse {
		return nil, false, fmt.Errorf("Jira response exceeds %d bytes", maxJiraTableResponse)
	}
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return nil, false, fmt.Errorf("Jira returned %d", response.StatusCode)
	}
	var result struct {
		Issues        []map[string]any `json:"issues"`
		NextPageToken string           `json:"nextPageToken"`
	}
	if err := json.Unmarshal(bodyBytes, &result); err != nil {
		return nil, false, fmt.Errorf("decode Jira response: %w", err)
	}
	if result.Issues == nil {
		result.Issues = []map[string]any{}
	}
	return result.Issues, result.NextPageToken != "", nil
}

func jiraTableRequestedFields(fields []jiraTableField) []string {
	seen := map[string]bool{}
	var requested []string
	for _, field := range fields {
		if !strings.HasPrefix(field.Field, "fields.") {
			continue
		}
		name := strings.Split(strings.TrimPrefix(field.Field, "fields."), ".")[0]
		if !seen[name] {
			seen[name] = true
			requested = append(requested, name)
		}
	}
	sort.Strings(requested)
	return requested
}

func jiraTableResponse(tab jiraTableTab, baseURL string, issues []map[string]any, truncated bool) map[string]any {
	columns := make([]string, len(tab.Fields))
	for i, field := range tab.Fields {
		columns[i] = field.Label
	}
	rows := make([]map[string]any, 0, len(issues))
	for _, issue := range issues {
		row := make(map[string]any, len(tab.Fields))
		for _, field := range tab.Fields {
			value := jiraTableValue(issue, field.Field)
			text := jiraTableString(value)
			if field.CellType == "link" {
				key := jiraTableString(issue["key"])
				if key != "" {
					cell := map[string]any{"display": text, "href": baseURL + "/browse/" + key}
					if field.Format != "" {
						cell["lines"] = []map[string]string{{"text": text, "format": field.Format}}
					}
					row[field.Label] = cell
					continue
				}
			}
			if field.CellType == "knots" {
				row[field.Label] = jiraTableKnots(value, field.Knots)
				continue
			}
			if field.CellType == "progress" {
				if progress := jiraTableProgress(value, field.Label); progress != nil {
					row[field.Label] = progress
				} else {
					row[field.Label] = "—"
				}
				continue
			}
			if field.Format != "" {
				row[field.Label] = map[string]any{"lines": []map[string]string{{"text": text, "format": field.Format}}}
				continue
			}
			row[field.Label] = text
		}
		rows = append(rows, row)
	}
	return map[string]any{
		"tab":       tab.ID,
		"columns":   columns,
		"rows":      rows,
		"truncated": truncated,
	}
}

func jiraTableKnots(value any, configured []jiraTableKnot) map[string]any {
	current := -1
	status := jiraTableString(value)
	for i, knot := range configured {
		if strings.EqualFold(knot.Value, status) {
			current = i
			break
		}
	}
	knots := make([]map[string]string, len(configured))
	for i, knot := range configured {
		state := "upcoming"
		if i < current || (i == current && i == len(configured)-1) {
			state = "complete"
		} else if i == current {
			state = "current"
		}
		knots[i] = map[string]string{"state": state, "tooltip": knot.Label}
	}
	return map[string]any{"knots": knots}
}

func jiraTableProgress(value any, label string) map[string]any {
	fields, ok := value.(map[string]any)
	if !ok {
		return nil
	}
	current, currentOK := jiraTableNumber(fields["progress"])
	total, totalOK := jiraTableNumber(fields["total"])
	if !currentOK || !totalOK {
		return nil
	}
	detail := fmt.Sprintf("%g / %g", current, total)
	if total <= 0 {
		return map[string]any{"progress": map[string]any{
			"value":  0,
			"max":    1,
			"label":  label,
			"detail": "No progress recorded",
		}}
	}
	return map[string]any{"progress": map[string]any{
		"value":  current,
		"max":    total,
		"label":  label,
		"detail": detail,
	}}
}

func jiraTableNumber(value any) (float64, bool) {
	number, ok := value.(float64)
	return number, ok
}

func jiraTableValue(issue map[string]any, field string) any {
	var value any = issue
	for _, segment := range strings.Split(field, ".") {
		object, ok := value.(map[string]any)
		if !ok {
			return nil
		}
		value = object[segment]
	}
	return value
}

func jiraTableString(value any) string {
	switch typed := value.(type) {
	case nil:
		return ""
	case string:
		return typed
	case bool, float64:
		return fmt.Sprint(typed)
	case []any:
		values := make([]string, 0, len(typed))
		for _, item := range typed {
			if text := jiraTableString(item); text != "" {
				values = append(values, text)
			}
		}
		return strings.Join(values, ", ")
	case map[string]any:
		for _, key := range []string{"displayName", "name", "value", "key"} {
			if text := jiraTableString(typed[key]); text != "" {
				return text
			}
		}
		if _, ok := typed["content"]; ok {
			return jiraADFText(typed)
		}
	}
	return ""
}

func jiraADFText(value any) string {
	var text strings.Builder
	var walk func(any)
	walk = func(item any) {
		switch node := item.(type) {
		case map[string]any:
			if value, ok := node["text"].(string); ok {
				text.WriteString(value)
			}
			if content, ok := node["content"].([]any); ok {
				for _, child := range content {
					walk(child)
				}
				if node["type"] == "paragraph" {
					text.WriteByte('\n')
				}
			}
		case []any:
			for _, child := range node {
				walk(child)
			}
		}
	}
	walk(value)
	return strings.TrimSpace(text.String())
}
