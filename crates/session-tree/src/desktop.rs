//! Panel-only actions for the native Desktop package.
use super::*;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
mod client;
use client::Client;

#[derive(Clone, Copy, PartialEq)]
enum Draft {
    Summary,
    Title,
}

struct Job {
    id: String,
    kind: Draft,
    task: JoinHandle<Result<String>>,
}

#[derive(Default)]
pub(super) struct Desktop {
    job: Option<Job>,
    pending: Option<Confirmation>,
}
struct Confirmation {
    id: String,
    host: String,
    action: String,
    ticket: String,
    started: Instant,
}

fn path(data: &Path, id: &str) -> PathBuf {
    data.join("summaries").join(format!("{id}.json"))
}
fn saved(data: &Path, id: &str) -> Option<Value> {
    let bytes = fs::read(path(data, id)).ok()?;
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    (value["id"] == id && value["text"].is_string()).then_some(value)
}
// Panels in separate MCP processes share the same data directory. Hold this guard
// from before reading the conversation until the summary has been persisted.
fn lock_thread(data: &Path, id: &str) -> Result<fs::File> {
    let mut options = fs::File::options();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Only the owner may open a delete-on-close file. Closing a competing
        // handle would otherwise leave the file pending deletion until the owner exits.
        const FILE_FLAG_DELETE_ON_CLOSE: u32 = 0x04000000;
        options
            .share_mode(0)
            .custom_flags(FILE_FLAG_DELETE_ON_CLOSE);
    }
    let file = match options.open(data.join(format!("{id}.lock"))) {
        Ok(file) => file,
        #[cfg(windows)]
        Err(error) if error.raw_os_error() == Some(32) => bail!("busy"), // ERROR_SHARING_VIOLATION
        Err(_) => bail!("storage"),
    };
    #[cfg(not(windows))]
    file.try_lock().context("busy")?;
    Ok(file)
}

fn remove_cached(file: &Path) -> Result<()> {
    match fs::remove_file(file) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(_) => bail!("storage"),
    }
}

fn confirmed_method(action: &str) -> Option<&'static str> {
    match action {
        "archive" => Some("thread/archive"),
        "restore" => Some("thread/unarchive"),
        "delete" => Some("thread/delete"),
        _ => None,
    }
}

fn visible_id(node: &Value) -> Option<&str> {
    let id = node["nativeId"].as_str()?;
    (valid_id(id) && node["missing"] != true && node["subagent"] != true && node["id"] == key(id))
        .then_some(id)
}

fn check_title(expected: &Value, node: &Value, live: &Value) -> Result<()> {
    // Unnamed threads use the local index's fallback title.
    let actual = live["name"].as_str().filter(|name| !name.is_empty());
    let expected = expected.as_str().context("scope")?;
    if node["title"] != expected
        || actual.is_some_and(|name| session_tree_codex::display_title(name) != expected)
    {
        bail!("title_conflict")
    }
    Ok(())
}

impl Desktop {
    fn summarizing(&self, id: &str) -> bool {
        self.job.as_ref().is_some_and(|job| {
            job.kind == Draft::Summary && job.id == id && !job.task.is_finished()
        })
    }

    pub fn decorate(&self, panel: &mut Value, data: &Path) {
        if panel["mode"] == "choose" {
            return;
        }
        if let Some(nodes) = panel["index"]["nodes"].as_array_mut() {
            for node in nodes {
                let Some(id) = visible_id(node) else {
                    continue;
                };
                let active = self.summarizing(id);
                if let Some(record) = saved(data, id) {
                    node["summaryStale"] = json!(
                        node["previewPending"] != true
                            && record["fingerprint"] != signature(&node["latestMessages"])
                    );
                    node["summary"] = record["text"].clone();
                }
                if active {
                    node["summarizing"] = json!(true);
                }
            }
        }
    }

    fn start_draft(
        &mut self,
        service: &Service,
        data: &Path,
        node: &Value,
        target: String,
        polish: bool,
        kind: Draft,
    ) -> Result<Value> {
        if let Some(job) = &self.job
            && !job.task.is_finished()
        {
            if kind == Draft::Title && job.kind == kind && job.id == target {
                return Ok(json!({"running":true}));
            }
            bail!("busy")
        }
        let guard = (kind == Draft::Summary)
            .then(|| lock_thread(data, &target))
            .transpose()?;
        let source = service.adapter.summary_source(&target)?;
        let home = service.adapter.home().to_owned();
        let cache = guard.map(|lock| {
            (
                lock,
                path(data, &target),
                signature(&node["latestMessages"]),
            )
        });
        let title = node["title"].clone();
        let id = target.clone();
        let task = std::thread::spawn(move || {
            let messages = session_tree_codex::summary_messages(&source, &id).context("no_text")?;
            let mut client = Client::start(&home, 110)?;
            let text = client.generate(json!({"title":title,"messages":messages}), polish, kind)?;
            if let Some((_lock, file, fingerprint)) = cache {
                write_json(
                    &file,
                    &json!({"id":id,"text":text,"fingerprint":fingerprint}),
                )
                .context("storage")?;
            }
            Ok(text)
        });
        self.job = Some(Job {
            id: target,
            kind,
            task,
        });
        Ok(json!({"running":true}))
    }

    fn draft_status(&mut self, data: &Path, target: &str, kind: Draft) -> Result<Value> {
        if let Some(job) = self
            .job
            .as_ref()
            .filter(|job| job.id == target && job.kind == kind)
        {
            if !job.task.is_finished() {
                return Ok(json!({"running":true}));
            }
            let job = self.job.take().context("generation")?;
            let text = job
                .task
                .join()
                .map_err(|_| anyhow::anyhow!("generation"))??;
            if kind == Draft::Title {
                return Ok(json!({"running":false, "title":text}));
            }
        }
        if kind == Draft::Title {
            bail!("generation")
        }
        let record = saved(data, target).context("generation")?;
        Ok(json!({"running":false,"summary":record["text"]}))
    }

    fn prepare(&mut self, id: String, host: String, args: &Value) -> Result<Value> {
        let action = args["action"].as_str().context("scope")?;
        confirmed_method(action).context("scope")?;
        let started = Instant::now();
        let ticket = signature(&json!([
            id,
            host,
            action,
            format!("{started:?}"),
            std::process::id()
        ]));
        self.pending = Some(Confirmation {
            id,
            host,
            action: action.to_owned(),
            ticket: ticket.clone(),
            started,
        });
        Ok(json!({"ticket":ticket}))
    }

    fn confirm(&mut self, id: &str, host: &str, action: &str, ticket: &Value) -> Result<()> {
        let token = self.pending.take().context("confirm")?;
        if token.id != id
            || token.host != host
            || token.action != action
            || ticket.as_str() != Some(token.ticket.as_str())
            || token.started.elapsed() > Duration::from_secs(90)
        {
            bail!("confirm")
        }
        Ok(())
    }

    fn execute(
        &mut self,
        operation: &str,
        args: &Value,
        panel: &Value,
        service: &Service,
    ) -> Result<Value> {
        let target = native_id(&args["target_id"])?;
        let host = native_id(&args["current_thread_id"])?;
        if panel["nativeId"] != host || panel["mode"] == "choose" {
            bail!("scope")
        }
        let nodes = panel["index"]["nodes"].as_array().context("scope")?;
        let node = nodes
            .iter()
            .find(|node| visible_id(node) == Some(target.as_str()))
            .context("scope")?;
        let data = service.path.parent().context("storage")?;
        let home = service.adapter.home();
        if !matches!(operation, "group_options" | "save_group") {
            let single = (operation != "activity").then_some(target.as_str());
            groups::check_links(data, panel, single)?;
        }
        match operation {
            "activity" => {
                let ids = nodes
                    .iter()
                    .filter(|node| node["archived"] != true)
                    .filter_map(visible_id);
                Ok(json!({"activity":service.adapter.activity(ids).unwrap_or(Value::Null)}))
            }
            "summary_status" => self.draft_status(data, &target, Draft::Summary),
            "title_status" => self.draft_status(data, &target, Draft::Title),
            "summarize" if node["previewPending"] == true => bail!("busy"),
            "summarize" | "suggest_title" => {
                let kind = if operation == "summarize" {
                    Draft::Summary
                } else {
                    Draft::Title
                };
                self.start_draft(service, data, node, target, args["polish"] == true, kind)
            }
            "group_options" => groups::manage(service, panel, None),
            "save_group" => groups::manage(service, panel, Some(args)),
            "rename" => {
                let title = args["title"].as_str().context("scope")?.trim();
                if title.is_empty() || title.chars().any(char::is_control) {
                    bail!("scope")
                }
                let _guard = lock_thread(data, &target)?;
                let (mut client, live) = Client::for_thread(home, &target)?;
                check_title(&args["expected_title"], node, &live)?;
                client.rename(&target, title)?;
                Ok(json!({}))
            }
            _ if self.summarizing(&target) => bail!("busy"),
            "clear_summary" => {
                let _guard = lock_thread(data, &target)?;
                remove_cached(&path(data, &target))?;
                Ok(json!({}))
            }
            "prepare" => self.prepare(target, host, args),
            "sections" => {
                let (mut client, live) = Client::for_thread(home, &target)?;
                Ok(json!({"sections":client.sections()?,"selected":live["section"]["id"]}))
            }
            "move" => {
                let (mut client, _) = Client::for_thread(home, &target)?;
                client.move_thread(&target, &args["section"])?;
                Ok(json!({}))
            }
            action => {
                let method = confirmed_method(action).context("unsupported")?;
                self.confirm(&target, &host, action, &args["ticket"])?;
                let _guard = lock_thread(data, &target)?;
                let (mut client, live) = Client::for_thread(home, &target)?;
                if live["status"]["type"] == "active" && action != "restore" {
                    bail!("locked")
                }
                client.call(method, json!({"threadId":target}))?;
                if action == "delete" {
                    // The host can close the panel before the UI requests another scan.
                    let index = service.lock_index().and_then(|_guard| {
                        let invalidated = remove_cached(&service.path);
                        groups::forget(data, &target)?;
                        invalidated
                    });
                    let summary = remove_cached(&path(data, &target));
                    if index.is_err() || summary.is_err() {
                        return Ok(json!({"cleanupFailed":true}));
                    }
                }
                Ok(json!({}))
            }
        }
    }
}

impl Server {
    pub(super) fn desktop_action(
        &mut self,
        name: &str,
        args: &Value,
        meta: &Value,
    ) -> Result<Value> {
        let (_, _, panel) = self.cached_panel.as_ref().context("scope")?;
        if !meta["threadId"].is_null() && native_id(&meta["threadId"])? != panel["nativeId"] {
            bail!("scope")
        }
        let operation = name.strip_prefix("session_tree_").context("scope")?;
        let data = self
            .desktop
            .execute(operation, args, panel, &self.service)?;
        if operation == "rename" || confirmed_method(operation).is_some() {
            self.service.reset();
            self.cached_panel = None;
        } else if operation == "save_group" {
            self.cached_panel = None;
        }
        let mut result = text_result(json!({"ok":true}), "SessionTree");
        result["_meta"] = json!({"desktop":data});
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const ROOT: &str = "00000000-0000-4000-8000-000000000001";
    const CHILD: &str = "00000000-0000-4000-8000-000000000002";

    fn panel() -> Value {
        json!({
            "mode":"current", "nativeId":ROOT,
            "index":{"nodes":[{"id":key(ROOT),"nativeId":ROOT},{"id":key(CHILD),"nativeId":CHILD}]}
        })
    }

    #[test]
    fn title_changes_since_opening_the_editor_are_not_overwritten() {
        let expected = json!("Original");
        let node = json!({"title":"Original"});
        assert!(check_title(&expected, &node, &json!({"name":null})).is_ok());
        assert!(check_title(&expected, &node, &json!({"name":"Original"})).is_ok());
        assert!(check_title(&expected, &node, &json!({"name":"New"})).is_err());
        assert!(check_title(&json!("Stale"), &node, &json!({})).is_err());
    }

    #[test]
    fn title_draft_stays_in_memory_and_is_bound_to_the_requested_thread() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let mut desktop = Desktop {
            job: Some(Job {
                id: CHILD.into(),
                kind: Draft::Title,
                task: std::thread::spawn(|| Ok("A better title".into())),
            }),
            ..Default::default()
        };
        assert!(desktop.draft_status(data, ROOT, Draft::Title).is_err());
        assert!(desktop.draft_status(data, CHILD, Draft::Summary).is_err());
        while !desktop.job.as_ref().unwrap().task.is_finished() {
            std::thread::yield_now();
        }
        let draft = desktop.draft_status(data, CHILD, Draft::Title).unwrap();
        assert_eq!(draft["title"], "A better title");
        assert!(desktop.draft_status(data, CHILD, Draft::Title).is_err());
        assert!(!path(data, CHILD).exists());
    }

    #[test]
    fn summary_locks_are_shared_between_panels_and_scoped_to_one_thread() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let guard = lock_thread(data, CHILD).unwrap();
        for _ in 0..3 {
            assert_eq!(lock_thread(data, CHILD).unwrap_err().to_string(), "busy");
        }
        let _other = lock_thread(data, ROOT).unwrap();
        drop(guard);
        assert!(lock_thread(data, CHILD).is_ok());
    }

    #[test]
    fn management_requires_a_visible_target_and_a_matching_one_use_ticket() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let service = Service {
            adapter: CodexAdapter::new(data.into()),
            path: data.join("index.json"),
            snapshot: None,
            signature: None,
        };
        let mut desktop = Desktop::default();
        let mut panel = panel();
        let mut args = json!({"current_thread_id":ROOT,"target_id":CHILD,"action":"archive"});
        panel["index"]["nodes"][1]["previewPending"] = json!(true);
        assert_eq!(
            desktop
                .execute("summarize", &args, &panel, &service)
                .unwrap_err()
                .to_string(),
            "busy"
        );
        assert!(desktop.job.is_none());
        let preview = desktop.execute("prepare", &args, &panel, &service).unwrap();
        args["ticket"] = preview["ticket"].clone();
        // A mismatched attempt consumes the ticket even when the caller tries the original action next.
        for operation in ["delete", "archive"] {
            let error = desktop
                .execute(operation, &args, &panel, &service)
                .unwrap_err();
            assert_eq!(error.to_string(), "confirm");
        }
        for action in ["move", "unknown"] {
            args["action"] = json!(action);
            let error = desktop
                .execute("prepare", &args, &panel, &service)
                .unwrap_err();
            assert_eq!(error.to_string(), "scope");
        }
        args["action"] = json!("archive");
        args["target_id"] = json!("00000000-0000-4000-8000-000000000003");
        assert_eq!(
            desktop
                .execute("prepare", &args, &panel, &service)
                .unwrap_err()
                .to_string(),
            "scope"
        );
    }

    #[test]
    fn cached_summaries_only_appear_on_their_visible_branch_and_indicate_changes() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let desktop = Desktop::default();
        let mut panel = panel();
        let record = json!({
            "id":CHILD, "text":"Branch-specific summary", "fingerprint":signature(&Value::Null)
        });
        write_json(&path(data, CHILD), &record).unwrap();
        for flag in ["missing", "subagent"] {
            let mut hidden = panel.clone();
            hidden["index"]["nodes"][1][flag] = json!(true);
            desktop.decorate(&mut hidden, data);
            assert!(hidden["index"]["nodes"][1]["summary"].is_null());
        }
        desktop.decorate(&mut panel, data);
        let nodes = &mut panel["index"]["nodes"];
        assert!(nodes[0]["summary"].is_null());
        assert_eq!(nodes[1]["summaryStale"], false);
        nodes[1]["latestMessages"] = json!({"user":"a follow-up"});
        nodes[1]["previewPending"] = json!(true);
        desktop.decorate(&mut panel, data);
        assert_eq!(panel["index"]["nodes"][1]["summaryStale"], false);
        assert_eq!(panel["index"]["nodes"][1]["summary"], record["text"]);
        panel["index"]["nodes"][1]["previewPending"] = json!(false);
        desktop.decorate(&mut panel, data);
        assert_eq!(panel["index"]["nodes"][1]["summaryStale"], true);
        remove_cached(&path(data, CHILD)).unwrap();
        assert!(saved(data, CHILD).is_none());
    }
}
