//! Local display groups. Codex parent links are never rewritten.
use super::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(super) struct Group {
    name: String,
    roots: Vec<String>,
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

fn find<'a>(groups: &'a [Group], root: &str) -> Option<&'a Group> {
    groups.iter().find(|g| g.roots.iter().any(|id| id == root))
}

// Each tree stays a separate root, even when the host is a deeply nested side chat.
pub(super) fn expand(index: &Index, selected: &mut Index, groups: &[Group]) -> Option<Group> {
    let root = selected.root_id.as_deref()?.strip_prefix("codex:")?;
    let group = find(groups, root)?;
    let mut visible = vec![root.to_owned()];
    for id in &group.roots {
        if visible.contains(id) || !valid_id(id) {
            continue;
        }
        let other = family(index, &key(id));
        if other.root_id.as_ref() == Some(&key(id))
            && other
                .nodes
                .iter()
                .any(|node| node.native_id.as_ref() == Some(id) && !node.missing)
        {
            selected.nodes.extend(other.nodes);
            visible.push(id.clone());
        }
    }
    Some(Group {
        name: group.name.clone(),
        roots: visible,
    })
}

fn roots(index: &Index) -> impl Iterator<Item = &session_tree_core::Node> {
    let ids: BTreeSet<_> = index
        .nodes
        .iter()
        .filter(|n| !n.subagent)
        .map(|n| n.id.as_str())
        .collect();
    index.nodes.iter().filter(move |node| {
        node.agent == "codex"
            && !node.missing
            && !node.subagent
            && node.native_id.as_deref().is_some_and(valid_id)
            && !node.parent_id.as_deref().is_some_and(|id| ids.contains(id))
    })
}

pub(super) fn manage(service: &Service, panel: &Value, args: &Value, edit: bool) -> Result<Value> {
    let data = service.path.parent().context("storage")?;
    let root = panel["index"]["rootId"]
        .as_str()
        .and_then(|id| id.strip_prefix("codex:"))
        .context("scope")?;
    let _guard = service.lock_index()?;
    let mut groups = read(data)?;
    let current = find(&groups, root);
    let version = signature(&json!(current));
    let index = service.read().context("scope")?;
    let assigned: BTreeSet<_> = groups
        .iter()
        .filter(|group| Some(*group) != current)
        .flat_map(|group| group.roots.iter().map(String::as_str))
        .collect();
    let mut choices = Vec::new();
    let mut available = BTreeSet::new();
    for node in roots(&index) {
        let id = node.native_id.as_deref().context("scope")?;
        if assigned.contains(id) {
            continue;
        }
        available.insert(id);
        if !edit {
            choices.push(json!({"id":id, "title":node.title,"workspace":node.workspace, "updatedAt":node.extra.get("updatedAt")}));
        }
    }
    if !available.contains(root) {
        bail!("scope")
    }
    if !edit {
        return Ok(json!({"choices":choices,"group":current,"version":version,"root":root}));
    }
    if args["version"] != version {
        bail!("conflict")
    }
    let ids: Vec<String> = args["roots"]
        .as_array()
        .context("scope")?
        .iter()
        .map(native_id)
        .collect::<Result<_>>()?;
    groups.retain(|group| !group.roots.iter().any(|id| id == root));
    if !ids.is_empty() {
        let name = args["name"].as_str().context("scope")?.trim();
        if name.is_empty()
            || name.chars().any(char::is_control)
            || ids.len() < 2
            || !ids.iter().any(|id| id == root)
            || !ids.iter().all(|id| available.remove(id.as_str()))
        {
            bail!("conflict")
        }
        groups.push(Group {
            name: name.into(),
            roots: ids,
        });
    } else if args["name"] != "" {
        bail!("scope")
    }
    save(data, &groups)?;
    Ok(json!({}))
}

// Called under the same storage lock as index invalidation.
pub(super) fn forget(data: &Path, id: &str) -> Result<()> {
    let mut groups = read(data)?;
    if find(&groups, id).is_some() {
        for group in &mut groups {
            group.roots.retain(|root| root != id);
        }
        groups.retain(|g| g.roots.len() >= 2);
        save(data, &groups)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use session_tree_core::Node;
    const A: &str = "00000000-0000-4000-8000-000000000001";
    const B: &str = "00000000-0000-4000-8000-000000000002";
    const SIDE: &str = "00000000-0000-4000-8000-000000000003";
    const OTHER: &str = "00000000-0000-4000-8000-000000000004";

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
        let index = create_index(records, vec![]).unwrap();
        write_json(&service.path, &index).unwrap();
        let panel = panel_snapshot(&index, &json!({"threadId":SIDE}), &Value::Null, &[]).unwrap();
        let options = manage(&service, &panel, &json!({}), false).unwrap();
        assert_eq!(options["choices"].as_array().unwrap().len(), 3);
        let mut args = json!({"name":" Research ", "roots":[A,SIDE], "version":options["version"]});
        assert!(manage(&service, &panel, &args, true).is_err());
        args["roots"] = json!([A, A]);
        assert!(manage(&service, &panel, &args, true).is_err());
        args["roots"] = json!([A, B]);
        manage(&service, &panel, &args, true).unwrap();
        assert!(manage(&service, &panel, &args, true).is_err());
        let groups = read(data).unwrap();
        for host in [SIDE, B] {
            let view =
                panel_snapshot(&index, &json!({"threadId":host}), &Value::Null, &groups).unwrap();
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
        forget(data, B).unwrap();
        assert!(read(data).unwrap().is_empty());
    }
}
