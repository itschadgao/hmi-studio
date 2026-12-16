package pm

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestHmiSubprojects(t *testing.T) {
	base := t.TempDir()
	data := filepath.Join(base, "studio")
	e := &Engine{data: filepath.Join(base, "pm")}
	e.UseWorkspaceData(data)
	const id = "abc12345abc12345abc12345abc12345"
	write := func(path string, value any) {
		t.Helper()
		buf, err := json.Marshal(value)
		if err != nil || os.MkdirAll(filepath.Dir(path), 0755) != nil || os.WriteFile(path, buf, 0644) != nil {
			t.Fatal("cannot prepare isolated workspace data")
		}
	}
	group := filepath.Join(data, "workspace-folders", "工厂")
	project := filepath.Join(group, "包装线")
	index := filepath.Join(data, "workspaces.json")
	marker := func(dir string, key string) {
		write(filepath.Join(dir, ".hmi-studio", "workspace.json"), map[string]any{"id": key, "version": 1})
	}
	register := func(dir string) {
		write(index, map[string]any{id: map[string]string{"path": dir}})
	}
	marker(project, id)
	if _, err := e.BrowseWorkspace(project, ""); err == nil {
		t.Fatal("unregistered project was accepted")
	}
	register(project)
	if _, err := e.BrowseWorkspace(project, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := e.registeredRoot(project); err == nil {
		t.Fatal("ordinary HMI folder gained project administration permissions")
	}
	marker(project, "00000000000000000000000000000000")
	if _, err := e.BrowseWorkspace(project, ""); err == nil {
		t.Fatal("changed identity was accepted")
	}
	for _, dir := range []string{group, filepath.Join(project, "docs"), filepath.Join(data, "other", "site", "PLC")} {
		register(dir)
		marker(dir, id)
		if _, err := e.BrowseWorkspace(dir, ""); err == nil {
			t.Fatal("unexpected folder allowed", dir)
		}
	}
}
