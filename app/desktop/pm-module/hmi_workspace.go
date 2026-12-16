package pm

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
)

// UseWorkspaceData 只在画面工坊启动本机引擎时设置，不通过桌面调用表暴露。
func (e *Engine) UseWorkspaceData(dir string) {
	e.workspaceData = dir
}

// 额外允许普通 HMI 文件夹使用资料、文件统计和本地 Git。项目配置、
// 协作、快照、文件归位和 Agent 执行范围仍然只接受正式登记项目。
func (e *Engine) workspaceToolRoot(path string) (string, error) {
	root, err := e.registeredRoot(path)
	if err == nil || e.workspaceData == "" {
		return root, err
	}
	root, err = localPath(path)
	if err != nil {
		return "", err
	}
	denied := errors.New("工作区未登记、已离线或标记已变化，请重新选择工作区")
	data, err := localPath(e.workspaceData)
	if err != nil {
		return "", denied
	}
	// 本机工作区包含授权、索引与浏览器数据。只接受明确登记的独立工作区。
	for _, dir := range []string{data, e.data} {
		if rel, er := filepath.Rel(root, dir); er == nil && (rel == "." || filepath.IsLocal(rel)) {
			return "", denied
		}
		if rel, er := filepath.Rel(dir, root); er == nil && filepath.IsLocal(rel) &&
			(dir != data || !projectStoragePath(rel)) {
			return "", denied
		}
	}
	index := filepath.Join(data, "workspaces.json")
	if rejectLinks(index) != nil {
		return "", denied
	}
	registry, err := os.ReadFile(index)
	var entries map[string]struct {
		Path string
	}
	if err != nil || json.Unmarshal(registry, &entries) != nil {
		return "", denied
	}
	for id, entry := range entries {
		if !strings.EqualFold(filepath.Clean(entry.Path), root) || len(id) != 32 {
			continue
		}
		marker := filepath.Join(root, ".hmi-studio", "workspace.json")
		if _, er := hex.DecodeString(id); er != nil || rejectLinks(marker) != nil {
			return "", denied
		}
		raw, er := os.ReadFile(marker)
		var manifest struct {
			Version int
			ID      string
		}
		if er == nil && json.Unmarshal(raw, &manifest) == nil && manifest.Version == 1 && manifest.ID == id {
			return root, nil
		}
	}
	return "", denied
}

// Only the two HMI project layouts may be considered inside the app data root.
// Both still require matching registration, marker and link checks.
func projectStoragePath(rel string) bool {
	parts := strings.Split(rel, string(filepath.Separator))
	return len(parts) == 2 && strings.EqualFold(parts[0], "workspaces") ||
		len(parts) == 3 && strings.EqualFold(parts[0], "workspace-folders")
}
