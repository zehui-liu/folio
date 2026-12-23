/*
 * Copyright 2026 Folio contributors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

//! MCP config CRUD for the three Claude Code scopes.
//!
//! User/local servers live in `~/.claude.json`; project servers live in the
//! workspace `.mcp.json`. Writes are atomic, preserve unrelated keys, and never
//! put secret env/header values into error messages or logs.
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpConfigServer {
    pub name: String,
    pub scope: String,
    pub config: Value,
    pub path: String,
    pub approved: Option<bool>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpConfigSaveResult {
    pub path: String,
    pub warning: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpConfigDeleteResult {
    pub path: String,
    pub removed: bool,
    pub warning: Option<String>,
}

fn home_dir() -> Result<PathBuf, String> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| "HOME is not set".to_string())
}

fn validate_scope(scope: &str) -> Result<(), String> {
    match scope {
        "user" | "local" | "project" => Ok(()),
        other => Err(format!("unsupported MCP scope: {other}")),
    }
}

fn project_dir(cwd: Option<&str>) -> Result<PathBuf, String> {
    let raw = cwd.ok_or_else(|| "a project directory is required for this scope".to_string())?;
    let path = PathBuf::from(raw);
    if raw.trim().is_empty() || !path.is_absolute() {
        return Err("the project directory must be an absolute path".to_string());
    }
    Ok(path)
}

fn config_path(scope: &str, cwd: Option<&str>) -> Result<PathBuf, String> {
    validate_scope(scope)?;
    match scope {
        "user" | "local" => Ok(home_dir()?.join(".claude.json")),
        "project" => Ok(project_dir(cwd)?.join(".mcp.json")),
        _ => unreachable!(),
    }
}

fn read_root(path: &Path) -> Result<Value, String> {
    if !path.exists() {
        return Ok(json!({}));
    }
    let data = fs::read_to_string(path)
        .map_err(|error| format!("failed to read {}: {error}", path.display()))?;
    let value: Value = serde_json::from_str(&data)
        .map_err(|error| format!("{} is not valid JSON: {error}", path.display()))?;
    if !value.is_object() {
        return Err(format!("{} must contain a JSON object", path.display()));
    }
    Ok(value)
}

fn ensure_object<'a>(parent: &'a mut Map<String, Value>, key: &str) -> &'a mut Map<String, Value> {
    let entry = parent
        .entry(key.to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !entry.is_object() {
        *entry = Value::Object(Map::new());
    }
    entry
        .as_object_mut()
        .expect("entry was just normalized to an object")
}

fn servers_mut<'a>(
    root: &'a mut Value,
    scope: &str,
    cwd: Option<&str>,
) -> Result<&'a mut Map<String, Value>, String> {
    let root = root
        .as_object_mut()
        .ok_or_else(|| "MCP config root must be an object".to_string())?;
    match scope {
        "user" => Ok(ensure_object(root, "mcpServers")),
        "local" => {
            let cwd = project_dir(cwd)?.to_string_lossy().to_string();
            let projects = ensure_object(root, "projects");
            let project = ensure_object(projects, &cwd);
            Ok(ensure_object(project, "mcpServers"))
        }
        "project" => Ok(ensure_object(root, "mcpServers")),
        other => Err(format!("unsupported MCP scope: {other}")),
    }
}

fn servers_ref<'a>(
    root: &'a Value,
    scope: &str,
    cwd: Option<&str>,
) -> Option<&'a Map<String, Value>> {
    match scope {
        "user" => root.get("mcpServers")?.as_object(),
        "local" => {
            let cwd = project_dir(cwd).ok()?.to_string_lossy().to_string();
            root.get("projects")?
                .get(&cwd)?
                .get("mcpServers")?
                .as_object()
        }
        "project" => root.get("mcpServers")?.as_object(),
        _ => None,
    }
}

fn remove_server(
    root: &mut Value,
    scope: &str,
    cwd: Option<&str>,
    name: &str,
) -> Result<bool, String> {
    let removed = match scope {
        "user" => root
            .get_mut("mcpServers")
            .and_then(Value::as_object_mut)
            .map(|servers| servers.remove(name).is_some())
            .unwrap_or(false),
        "local" => {
            let cwd = project_dir(cwd)?.to_string_lossy().to_string();
            root.get_mut("projects")
                .and_then(Value::as_object_mut)
                .and_then(|projects| projects.get_mut(&cwd))
                .and_then(Value::as_object_mut)
                .and_then(|project| project.get_mut("mcpServers"))
                .and_then(Value::as_object_mut)
                .map(|servers| servers.remove(name).is_some())
                .unwrap_or(false)
        }
        "project" => root
            .get_mut("mcpServers")
            .and_then(Value::as_object_mut)
            .map(|servers| servers.remove(name).is_some())
            .unwrap_or(false),
        other => return Err(format!("unsupported MCP scope: {other}")),
    };
    Ok(removed)
}

fn validate_server_config(config: &Value) -> Result<(), String> {
    let object = config
        .as_object()
        .ok_or_else(|| "MCP server config must be a JSON object".to_string())?;
    let transport = object
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_else(|| {
            if object.get("url").and_then(Value::as_str).is_some() {
                "http"
            } else {
                "stdio"
            }
        });
    match transport {
        "stdio" => {
            let command = object
                .get("command")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim();
            if command.is_empty() {
                return Err("stdio MCP servers require a command".to_string());
            }
        }
        "http" | "sse" | "ws" => {
            let url = object
                .get("url")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim();
            if url.is_empty() {
                return Err(format!("{transport} MCP servers require a URL"));
            }
        }
        other => return Err(format!("unsupported MCP transport: {other}")),
    }
    if let Some(args) = object.get("args") {
        let args = args
            .as_array()
            .ok_or_else(|| "MCP args must be an array of strings".to_string())?;
        if args.iter().any(|arg| !arg.is_string()) {
            return Err("MCP args must be an array of strings".to_string());
        }
    }
    for key in ["env", "headers"] {
        let Some(value) = object.get(key) else {
            continue;
        };
        let map = value
            .as_object()
            .ok_or_else(|| format!("MCP {key} must be an object of strings"))?;
        if map.values().any(|value| !value.is_string()) {
            return Err(format!("MCP {key} values must be strings"));
        }
    }
    Ok(())
}

fn resolve_write_path(path: &Path) -> PathBuf {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() => {
            if let Ok(target) = fs::canonicalize(path) {
                return target;
            }
            if let Ok(target) = fs::read_link(path) {
                return if target.is_absolute() {
                    target
                } else {
                    path.parent()
                        .unwrap_or_else(|| Path::new("."))
                        .join(target)
                };
            }
            path.to_path_buf()
        }
        _ => path.to_path_buf(),
    }
}

fn write_root(path: &Path, root: &Value) -> Result<(), String> {
    // temp+rename would otherwise replace a dotfile symlink with a regular
    // file. Resolve it once and write through to the real target.
    let resolved = resolve_write_path(path);
    let path = resolved.as_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("failed to create {}: {error}", parent.display()))?;
    }
    let mut data = serde_json::to_vec_pretty(root)
        .map_err(|error| format!("failed to serialize MCP config: {error}"))?;
    data.push(b'\n');
    let file_name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("mcp.json");
    let temp = path.with_file_name(format!(
        ".{file_name}.{}.tmp",
        uuid::Uuid::new_v4()
    ));
    fs::write(&temp, data)
        .map_err(|error| format!("failed to write {}: {error}", temp.display()))?;
    if let Ok(metadata) = fs::metadata(path) {
        let _ = fs::set_permissions(&temp, metadata.permissions());
    } else {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&temp, fs::Permissions::from_mode(0o600));
        }
    }
    fs::rename(&temp, path).map_err(|error| {
        let _ = fs::remove_file(&temp);
        format!("failed to replace {}: {error}", path.display())
    })
}

fn string_array(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn project_approval_sets(cwd: &str) -> Option<(Vec<String>, Vec<String>)> {
    let path = home_dir().ok()?.join(".claude.json");
    let root = read_root(&path).ok()?;
    let project = root.get("projects")?.get(cwd)?;
    Some((
        string_array(project.get("enabledMcpjsonServers")),
        string_array(project.get("disabledMcpjsonServers")),
    ))
}

fn update_project_approval(
    cwd: Option<&str>,
    name: &str,
    approved: bool,
) -> Result<(), String> {
    let cwd = project_dir(cwd)?.to_string_lossy().to_string();
    let path = home_dir()?.join(".claude.json");
    update_project_approval_at(&path, &cwd, name, approved)
}

fn update_project_approval_at(
    path: &Path,
    cwd: &str,
    name: &str,
    approved: bool,
) -> Result<(), String> {
    let mut root = read_root(path)?;
    let root_object = root
        .as_object_mut()
        .ok_or_else(|| "Claude config root must be an object".to_string())?;
    let projects = ensure_object(root_object, "projects");
    let project = ensure_object(projects, &cwd);

    let enabled = project
        .entry("enabledMcpjsonServers".to_string())
        .or_insert_with(|| Value::Array(Vec::new()));
    if !enabled.is_array() {
        *enabled = Value::Array(Vec::new());
    }
    let enabled = enabled
        .as_array_mut()
        .expect("enabledMcpjsonServers was just normalized");
    enabled.retain(|item| item.as_str() != Some(name));
    if approved {
        enabled.push(Value::String(name.to_string()));
    }

    let disabled = project
        .entry("disabledMcpjsonServers".to_string())
        .or_insert_with(|| Value::Array(Vec::new()));
    if !disabled.is_array() {
        *disabled = Value::Array(Vec::new());
    }
    disabled
        .as_array_mut()
        .expect("disabledMcpjsonServers was just normalized")
        .retain(|item| item.as_str() != Some(name));

    write_root(path, &root)
}

pub fn list(cwd: Option<&str>) -> Result<Vec<McpConfigServer>, String> {
    let mut result = Vec::new();
    let project_approvals = cwd.and_then(project_approval_sets);
    for scope in ["user", "local", "project"] {
        if scope != "user" && cwd.is_none() {
            continue;
        }
        let path = config_path(scope, cwd)?;
        let root = match read_root(&path) {
            Ok(root) => root,
            Err(error) => {
                if path.exists() {
                    return Err(error);
                }
                continue;
            }
        };
        let Some(servers) = servers_ref(&root, scope, cwd) else {
            continue;
        };
        for (name, config) in servers {
            result.push(McpConfigServer {
                name: name.clone(),
                scope: scope.to_string(),
                config: config.clone(),
                path: path.to_string_lossy().to_string(),
                approved: if scope == "project" {
                    project_approvals.as_ref().map(|(enabled, disabled)| {
                        enabled.iter().any(|item| item == name)
                            && !disabled.iter().any(|item| item == name)
                    })
                } else {
                    None
                },
            });
        }
    }
    result.sort_by(|left, right| {
        left.scope
            .cmp(&right.scope)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    Ok(result)
}

pub fn save(
    cwd: Option<&str>,
    scope: &str,
    name: &str,
    config: Value,
    previous_name: Option<&str>,
    previous_scope: Option<&str>,
) -> Result<McpConfigSaveResult, String> {
    validate_scope(scope)?;
    let name = name.trim();
    if name.is_empty() {
        return Err("MCP server name is required".to_string());
    }
    if name.len() > 120 {
        return Err("MCP server name is too long".to_string());
    }
    if name.chars().any(|ch| ch.is_control() || ch == '/') {
        return Err("MCP server name contains invalid characters".to_string());
    }
    validate_server_config(&config)?;

    let mut files: HashMap<PathBuf, Value> = HashMap::new();
    let mut approval_warnings = Vec::new();
    let previous_name = previous_name.map(str::trim).filter(|value| !value.is_empty());
    if let Some(previous_scope) = previous_scope {
        if previous_scope != scope || previous_name.is_some_and(|previous| previous != name) {
            let previous_name = previous_name
                .ok_or_else(|| "previous MCP server name is required".to_string())?;
            let previous_path = config_path(previous_scope, cwd)?;
            let root = match files.remove(&previous_path) {
                Some(root) => root,
                None => read_root(&previous_path)?,
            };
            let mut root = root;
            let removed = remove_server(&mut root, previous_scope, cwd, previous_name)?;
            files.insert(previous_path, root);
            if removed && previous_scope == "project" {
                if let Err(error) = update_project_approval(cwd, previous_name, false) {
                    approval_warnings.push(error);
                }
            }
        }
    }

    let path = config_path(scope, cwd)?;
    let mut root = match files.remove(&path) {
        Some(root) => root,
        None => read_root(&path)?,
    };
    servers_mut(&mut root, scope, cwd)?.insert(name.to_string(), config);
    files.insert(path.clone(), root);

    for (path, root) in files {
        write_root(&path, &root)?;
    }
    if scope == "project" {
        if let Err(error) = update_project_approval(cwd, name, true) {
            approval_warnings.push(error);
        }
    }
    Ok(McpConfigSaveResult {
        path: path.to_string_lossy().to_string(),
        warning: if approval_warnings.is_empty() {
            None
        } else {
            Some(approval_warnings.join("; "))
        },
    })
}

pub fn delete(
    cwd: Option<&str>,
    scope: &str,
    name: &str,
) -> Result<McpConfigDeleteResult, String> {
    validate_scope(scope)?;
    let path = config_path(scope, cwd)?;
    if !path.exists() {
        return Ok(McpConfigDeleteResult {
            path: path.to_string_lossy().to_string(),
            removed: false,
            warning: None,
        });
    }
    let mut root = read_root(&path)?;
    let removed = remove_server(&mut root, scope, cwd, name)?;
    if removed {
        write_root(&path, &root)?;
    }
    let warning = if removed && scope == "project" {
        update_project_approval(cwd, name, false).err()
    } else {
        None
    };
    Ok(McpConfigDeleteResult {
        path: path.to_string_lossy().to_string(),
        removed,
        warning,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "claude-sessions-mcp-{name}-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn validates_transports_and_env_values() {
        assert!(validate_server_config(&json!({
            "type": "stdio",
            "command": "npx",
            "args": ["-y", "server"]
        }))
        .is_ok());
        assert!(validate_server_config(&json!({
            "type": "http",
            "url": "https://example.com/mcp"
        }))
        .is_ok());
        assert!(validate_server_config(&json!({ "type": "stdio" })).is_err());
        assert!(validate_server_config(&json!({
            "type": "stdio",
            "command": "npx",
            "env": { "TOKEN": 1 }
        }))
        .is_err());
    }

    #[test]
    fn updates_project_approval_lists() {
        let dir = temp_dir("approval");
        let path = dir.join(".claude.json");
        let cwd = "/tmp/project";
        write_root(
            &path,
            &json!({ "projects": { cwd: { "enabledMcpjsonServers": [], "disabledMcpjsonServers": ["p"] } } }),
        )
        .unwrap();

        update_project_approval_at(&path, cwd, "p", true).unwrap();
        let root = read_root(&path).unwrap();
        assert_eq!(root["projects"][cwd]["enabledMcpjsonServers"], json!(["p"]));
        assert!(root["projects"][cwd]["disabledMcpjsonServers"]
            .as_array()
            .unwrap()
            .is_empty());

        update_project_approval_at(&path, cwd, "p", false).unwrap();
        let root = read_root(&path).unwrap();
        assert!(root["projects"][cwd]["enabledMcpjsonServers"]
            .as_array()
            .unwrap()
            .is_empty());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn navigates_user_and_local_scopes_without_disturbing_other_keys() {
        let mut root = json!({ "theme": "dark", "projects": { "/tmp/other": { "x": 1 } } });
        servers_mut(&mut root, "user", None)
            .unwrap()
            .insert("user-server".to_string(), json!({ "type": "stdio", "command": "u" }));
        servers_mut(&mut root, "local", Some("/tmp/project"))
            .unwrap()
            .insert("local-server".to_string(), json!({ "type": "stdio", "command": "l" }));
        assert_eq!(root["theme"], "dark");
        assert_eq!(root["projects"]["/tmp/other"]["x"], 1);
        assert_eq!(root["mcpServers"]["user-server"]["command"], "u");
        assert_eq!(
            root["projects"]["/tmp/project"]["mcpServers"]["local-server"]["command"],
            "l"
        );
        assert!(remove_server(&mut root, "local", Some("/tmp/project"), "local-server").unwrap());
        assert!(root["projects"]["/tmp/project"]["mcpServers"]
            .get("local-server")
            .is_none());
        assert_eq!(root["theme"], "dark");
    }

    #[test]
    fn updates_project_file_atomically() {
        let dir = temp_dir("save");
        let project = dir.join("project");
        fs::create_dir_all(&project).unwrap();
        let cwd = project.to_string_lossy().to_string();
        let path = config_path("project", Some(&cwd)).unwrap();
        let root = json!({
            "mcpServers": {
                "old": { "type": "stdio", "command": "old" }
            }
        });
        write_root(&path, &root).unwrap();

        let mut root = read_root(&path).unwrap();
        servers_mut(&mut root, "project", Some(&cwd))
            .unwrap()
            .insert(
                "new".to_string(),
                json!({ "type": "stdio", "command": "new" }),
            );
        write_root(&path, &root).unwrap();

        let saved = read_root(&path).unwrap();
        assert!(saved["mcpServers"]["old"].is_object());
        assert_eq!(saved["mcpServers"]["new"]["command"], "new");
        fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn preserves_symlinked_config_files() {
        use std::os::unix::fs::symlink;

        let dir = temp_dir("symlink");
        let target = dir.join("dotfiles-claude.json");
        let link = dir.join("claude.json");
        fs::write(&target, "{}\n").unwrap();
        symlink(&target, &link).unwrap();
        write_root(&link, &json!({ "mcpServers": { "s": { "type": "stdio", "command": "x" } } }))
            .unwrap();

        assert!(fs::symlink_metadata(&link)
            .expect("link metadata")
            .file_type()
            .is_symlink());
        let saved = read_root(&link).unwrap();
        assert_eq!(saved["mcpServers"]["s"]["command"], "x");
        assert!(fs::symlink_metadata(&target).expect("target metadata").is_file());
        fs::remove_dir_all(&dir).ok();
    }
}
