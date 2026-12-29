//! Local display groups. Codex parent links are never rewritten.
use super::*;
use serde::{Deserialize, Serialize};
use session_tree_core::{Node, family_root, forest};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Serialize, Deserialize)]
pub(super) struct Group {
    name: String,
    roots: Vec<String>,
}

impl Group {
    fn contains(&self, id: &str) -> bool {
        self.roots.iter().any(|root| root == id)
    }
}

fn read(data: &Path) -> Result<Vec<Group>> {
    match fs::read(data.join("groups.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).context("storage"),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(_) => bail!("storage"),
    }
}

fn save(data: &Path, groups: &[Group]) -> Result<()> {
    write_json(&data.join("groups.json"), &groups).context("storage")
}

pub(super) fn for_panel(data: &Path) -> Vec<Group> {
    // A damaged group file must not block opening individual conversations.
    read(data).unwrap_or_default()
}

// Use the same eligibility rules for the editor and saved links.
fn roots(index: &Index) -> impl Iterator<Item = (&str, &Node)> {
    let ids: BTreeSet<_> = index
        .nodes
        .iter()
        .filter(|n| !n.subagent)
        .map(|n| n.id.as_str())
        .collect();
    index.nodes.iter().filter_map(move |node| {
        let id = node.native_id.as_deref()?;
        let has_parent = node.parent_id.as_deref().is_some_and(|p| ids.contains(p));
        (node.agent == "codex"
            && !node.missing
            && !node.subagent
            && !has_parent
            && valid_id(id)
            && node.id == key(id))
        .then_some((id, node))
    })
}

pub(super) fn select(index: &Index, current: &str, groups: &[Group]) -> (Index, Option<Group>) {
    let root = family_root(index, current);
    if let Some(id) = root.as_deref().and_then(|id| id.strip_prefix("codex:"))
        && let Some(group) = groups.iter().find(|g| g.contains(id))
    {
        let mut available: BTreeSet<_> = roots(index).map(|(id, _)| id).collect();
        if !available.remove(id) {
            return (forest(index, current, root.as_slice()), None);
        }
        let mut visible = vec![id.to_owned()];
        for peer in &group.roots {
            if available.remove(peer.as_str()) {
                visible.push(peer.clone());
            }
        }
        let keys: Vec<_> = visible.iter().map(|id| key(id)).collect();
        let group = Group {
            name: group.name.clone(),
            roots: visible,
        };
        return (forest(index, current, &keys), Some(group));
    }
    (forest(index, current, root.as_slice()), None)
}

fn panel_root(panel: &Value) -> Result<&str> {
    panel["index"]["rootId"]
        .as_str()
        .and_then(|id| id.strip_prefix("codex:"))
        .context("scope")
}

// A second panel can detach a tree between opening a menu and confirming an action.
pub(super) fn check_links(data: &Path, panel: &Value, target: Option<&str>) -> Result<()> {
    let Some(visible) = panel["group"]["roots"].as_array() else {
        return Ok(());
    };
    let root = panel_root(panel)?;
    let groups = read(data)?;
    let current = groups.iter().find(|g| g.contains(root));
    let linked: BTreeSet<_> = current
        .into_iter()
        .flat_map(|g| g.roots.iter().map(String::as_str))
        .collect();
    if visible
        .iter()
        .all(|id| id.as_str().is_some_and(|id| linked.contains(id)))
    {
        return Ok(());
    }
    // Only a stale panel needs to resolve ancestry. A single target may still be in scope.
    if let Some(id) = target {
        let index: Index = serde_json::from_value(panel["index"].clone()).context("scope")?;
        let key = family_root(&index, &key(id)).context("scope")?;
        let owner = key.strip_prefix("codex:").context("scope")?;
        if owner == root || linked.contains(owner) {
            return Ok(());
        }
    }
    bail!("scope")
}

pub(super) fn manage(service: &Service, panel: &Value, edit: Option<&Value>) -> Result<Value> {
    let data = service.path.parent().context("storage")?;
    let root = panel_root(panel)?;
    let _guard = service.lock_index()?;
    let mut groups = read(data)?;
    let current = groups.iter().find(|g| g.contains(root));
    let version = signature(&json!(current));
    let index = service.read().context("scope")?;
    let mut available: BTreeMap<_, _> = roots(&index).map(|(id, node)| (id, Some(node))).collect();
    if !available.contains_key(root) {
        bail!("scope")
    }
    // Preserve unavailable members on a name-only edit. The user can explicitly uncheck them.
    if let Some(group) = current {
        for id in &group.roots {
            available.entry(id.as_str()).or_insert(None);
        }
    }
    for group in groups.iter().filter(|g| !g.contains(root)) {
        for id in &group.roots {
            available.remove(id.as_str());
        }
    }
    let Some(args) = edit else {
        let choices: Vec<_> = available.into_iter().map(|(id, node)| match node {
            Some(node) => json!({
                "id":id, "title":node.title,"workspace":node.workspace, "updatedAt":node.extra.get("updatedAt")
            }),
            None => json!({"id":id,"unavailable":true}),
        }).collect();
        return Ok(json!({"choices":choices,"group":current,"version":version,"root":root}));
    };
    if args["version"] != version {
        bail!("conflict")
    }
    let ids: Vec<String> = args["roots"]
        .as_array()
        .context("scope")?
        .iter()
        .map(native_id)
        .collect::<Result<_>>()?;
    let name = args["name"].as_str().context("scope")?.trim();
    if ids.is_empty() {
        if !name.is_empty() {
            bail!("scope")
        }
    } else if name.is_empty()
        || name.chars().any(char::is_control)
        || ids.len() < 2
        || !ids.iter().any(|id| id == root)
        || !ids.iter().all(|id| available.remove(id.as_str()).is_some())
    {
        bail!("conflict")
    }
    groups.retain(|group| !group.contains(root));
    if !ids.is_empty() {
        groups.push(Group {
            name: name.into(),
            roots: ids,
        });
    }
    save(data, &groups)?;
    Ok(json!({}))
}

// Called under the same storage lock as index invalidation.
pub(super) fn forget(data: &Path, id: &str) -> Result<()> {
    let mut groups = read(data)?;
    if let Some(group) = groups.iter_mut().find(|g| g.contains(id)) {
        group.roots.retain(|root| root != id);
        groups.retain(|g| g.roots.len() >= 2);
        save(data, &groups)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    const A: &str = "00000000-0000-4000-8000-000000000001";
    const B: &str = "00000000-0000-4000-8000-000000000002";
    const SIDE: &str = "00000000-0000-4000-8000-000000000003";
    const OTHER: &str = "00000000-0000-4000-8000-000000000004";

    fn test_index() -> Index {
        let records = [A, B, SIDE, OTHER]
            .into_iter()
            .map(|id| Node {
                agent: "codex".into(),
                native_id: Some(id.into()),
                id: key(id),
                parent_id: (id == SIDE).then(|| key(A)),
                ..Default::default()
            })
            .collect();
        create_index(records, vec![]).unwrap()
    }

    #[test]
    fn stale_and_duplicate_links_do_not_expand_scope_or_duplicate_issues() {
        let mut index = test_index();
        index.issues = vec![
            json!({"kind":"global"}),
            json!({"id":key(B)}),
            json!({"id":key(OTHER)}),
        ];
        let saved = Group {
            name: "Group".into(),
            roots: [B, A, B, SIDE, "absent"]
                .into_iter()
                .map(String::from)
                .collect(),
        };
        let (view, group) = select(&index, &key(SIDE), &[saved]);
        assert_eq!(group.unwrap().roots, [A, B]);
        assert_eq!(view.nodes.len(), 3);
        assert_eq!(view.issues, index.issues[..2]);
        assert_eq!(view.root_id, Some(key(A)));
        assert_eq!(view.current_id, Some(key(SIDE)));
    }

    #[test]
    fn link_from_a_side_chat_preserves_both_roots_and_detects_conflicting_edits() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let service = Service {
            path: data.join("index.json"),
            adapter: CodexAdapter::new(data.into()),
            snapshot: None,
            signature: None,
        };
        let index = test_index();
        write_json(&service.path, &index).unwrap();
        let panel = panel_snapshot(&index, Some(SIDE), None, &[]).unwrap();
        let options = manage(&service, &panel, None).unwrap();
        assert_eq!(options["choices"].as_array().unwrap().len(), 3);
        let mut args = json!({"name":" Research ", "roots":[A,SIDE], "version":options["version"]});
        assert!(manage(&service, &panel, Some(&args)).is_err());
        args["roots"] = json!([A, A]);
        assert!(manage(&service, &panel, Some(&args)).is_err());
        args["roots"] = json!([A, B]);
        manage(&service, &panel, Some(&args)).unwrap();
        assert!(manage(&service, &panel, Some(&args)).is_err());
        let groups = read(data).unwrap();
        for host in [SIDE, B] {
            let view = panel_snapshot(&index, Some(host), None, &groups).unwrap();
            assert_eq!(view["group"]["name"], "Research");
            assert_eq!(view["index"]["currentId"], key(host));
            let nodes = view["index"]["nodes"].as_array().unwrap();
            assert_eq!(nodes.len(), 3);
            assert_eq!(nodes.iter().filter(|n| n["parentId"].is_null()).count(), 2);
            assert_eq!(
                nodes.iter().find(|n| n["nativeId"] == SIDE).unwrap()["parentId"],
                key(A)
            );
        }
        let mut partial = index.clone();
        partial.nodes.retain(|n| n.id != key(B));
        write_json(&service.path, &partial).unwrap();
        let options = manage(&service, &panel, None).unwrap();
        assert!(
            options["choices"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["id"] == B && c["unavailable"] == true)
        );
        let edit = json!({"name":"Renamed","roots":[A,B],"version":options["version"]});
        manage(&service, &panel, Some(&edit)).unwrap();
        let restored = panel_snapshot(&index, Some(SIDE), None, &read(data).unwrap()).unwrap();
        assert_eq!(restored["group"], json!({"name":"Renamed","roots":[A,B]}));
        check_links(data, &restored, None).unwrap();
        forget(data, B).unwrap();
        assert!(check_links(data, &restored, None).is_err());
        assert!(check_links(data, &restored, Some(B)).is_err());
        check_links(data, &restored, Some(SIDE)).unwrap();
        assert!(read(data).unwrap().is_empty());
    }
}
