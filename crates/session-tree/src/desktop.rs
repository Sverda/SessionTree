//! Panel-only actions for the native Desktop package.
use super::*;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
mod client;
use client::Client;

#[derive(Default)]
pub(super) struct Desktop {
    job: Option<(String, JoinHandle<Result<()>>)>,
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
fn clear(data: &Path, id: &str) -> Result<()> {
    match fs::remove_file(path(data, id)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(_) => bail!("storage"),
    }
}

impl Desktop {
    pub fn decorate(&self, panel: &mut Value, data: &Path) {
        if panel["mode"] == "choose" {
            return;
        }
        if let Some(nodes) = panel["index"]["nodes"].as_array_mut() {
            for node in nodes {
                let Some(id) = node["nativeId"].as_str().filter(|v| valid_id(v)) else {
                    continue;
                };
                let active = self
                    .job
                    .as_ref()
                    .is_some_and(|(key, job)| key == id && !job.is_finished());
                if let Some(record) = saved(data, id) {
                    node["summaryStale"] =
                        json!(record["fingerprint"] != signature(&node["latestMessages"]));
                    node["summary"] = record["text"].clone();
                }
                if active {
                    node["summarizing"] = json!(true);
                }
            }
        }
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
        let node = panel["index"]["nodes"]
            .as_array()
            .and_then(|nodes| {
                nodes.iter().find(|node| {
                    node["nativeId"] == target
                        && node["id"] == key(&target)
                        && node["missing"] != true
                        && node["subagent"] != true
                })
            })
            .context("scope")?;
        let data = service.path.parent().context("storage")?;
        let home = service.adapter.home().to_owned();
        if operation == "summary_status" {
            if self.job.as_ref().is_some_and(|(key, _)| key == &target) {
                if !self.job.as_ref().unwrap().1.is_finished() {
                    return Ok(json!({"running":true}));
                }
                self.job
                    .take()
                    .unwrap()
                    .1
                    .join()
                    .map_err(|_| anyhow::anyhow!("generation"))??;
            }
            return Ok(
                json!({"running":false,"summary":saved(data,&target).context("generation")?["text"]}),
            );
        }
        if self.job.as_ref().is_some_and(|(key, job)| {
            !job.is_finished() && (key == &target || operation == "summarize")
        }) {
            bail!("busy")
        }
        if operation == "clear_summary" {
            clear(data, &target)?;
            return Ok(json!({}));
        }
        if operation == "summarize" {
            let source = service.adapter.summary_source(&target)?;
            let polish = args["polish"] == true;
            let file = path(data, &target);
            let fingerprint = signature(&node["latestMessages"]);
            let title = node["title"].clone();
            let id = target.clone();
            let task = std::thread::spawn(move || {
                let messages =
                    session_tree_codex::summary_messages(&source, &id).context("no_text")?;
                let mut client = Client::start(&home, 110)?;
                let text = client.summarize(json!({"title":title,"messages":messages}), polish)?;
                write_json(
                    &file,
                    &json!({"id":id,"text":text,"fingerprint":fingerprint}),
                )
                .context("storage")?;
                Ok(())
            });
            self.job = Some((target, task));
            return Ok(json!({"running":true}));
        }
        let thread = json!({"threadId":target});
        if operation == "prepare" {
            let action = args["action"].as_str().context("scope")?;
            if !matches!(action, "archive" | "restore" | "delete") {
                bail!("scope")
            }
            let started = Instant::now();
            let ticket = signature(&json!([
                target,
                host,
                action,
                format!("{started:?}"),
                std::process::id()
            ]));
            self.pending = Some(Confirmation {
                id: target,
                host,
                action: action.to_owned(),
                ticket: ticket.clone(),
                started,
            });
            return Ok(json!({"ticket":ticket}));
        }
        if matches!(operation, "archive" | "restore" | "delete") {
            let token = self.pending.take().context("confirm")?;
            if token.id != target
                || token.host != host
                || token.action != operation
                || args["ticket"] != token.ticket
                || token.started.elapsed() > Duration::from_secs(90)
            {
                bail!("confirm")
            }
        }
        let mut client = Client::start(&home, 12)?;
        let live = client.call("thread/read", thread.clone())?;
        if live["thread"]["id"] != target {
            bail!("scope")
        }
        if live["thread"]["status"]["type"] == "active" && matches!(operation, "archive" | "delete")
        {
            bail!("locked")
        }
        match operation {
            "sections" => {
                let mut sections = Vec::new();
                let mut cursor = Value::Null;
                loop {
                    let page =
                        client.call("threadSection/list", json!({"cursor":cursor,"limit":100}))?;
                    for section in page["data"].as_array().context("unsupported")? {
                        if section["id"].as_str().is_some_and(valid_id)
                            && section["name"].is_string()
                        {
                            sections.push(json!({"id":section["id"],"name":section["name"]}));
                        }
                    }
                    cursor = page["nextCursor"].clone();
                    if cursor.is_null() {
                        break;
                    }
                }
                return Ok(json!({"sections":sections,"selected":live["thread"]["section"]["id"]}));
            }
            "move" => {
                let section = if args["section"] == "" {
                    Value::Null
                } else {
                    json!(native_id(&args["section"])?)
                };
                client.call(
                    "thread/section/move",
                    json!({"threadId":target,"sectionId":section}),
                )?;
                let after = client.call("thread/read", thread)?;
                if after["thread"]["section"]["id"] != section {
                    bail!("failed")
                }
            }
            "archive" => {
                client.call("thread/archive", thread)?;
            }
            "restore" => {
                client.call("thread/unarchive", thread)?;
            }
            "delete" => {
                client.call("thread/delete", thread)?;
                if clear(data, &target).is_err() {
                    return Ok(json!({"cleanupFailed":true}));
                }
            }
            _ => bail!("unsupported"),
        }
        Ok(json!({}))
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
        if matches!(operation, "archive" | "restore" | "delete") {
            self.cached_panel = None;
            self.service.adapter = CodexAdapter::new(self.service.adapter.home().to_owned());
            self.service.snapshot = None;
            self.service.signature = None;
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
        let mut panel = json!({"mode":"current","nativeId":ROOT,"index":{"nodes":[{"id":key(ROOT),"nativeId":ROOT},{"id":key(CHILD),"nativeId":CHILD}]}});
        let mut args = json!({"current_thread_id":ROOT,"target_id":CHILD,"action":"archive"});
        let preview = desktop.execute("prepare", &args, &panel, &service).unwrap();
        args["ticket"] = preview["ticket"].clone();
        assert_eq!(
            desktop
                .execute("delete", &args, &panel, &service)
                .unwrap_err()
                .to_string(),
            "confirm"
        );
        assert_eq!(
            desktop
                .execute("archive", &args, &panel, &service)
                .unwrap_err()
                .to_string(),
            "confirm"
        );
        args["target_id"] = json!("00000000-0000-4000-8000-000000000003");
        assert_eq!(
            desktop
                .execute("prepare", &args, &panel, &service)
                .unwrap_err()
                .to_string(),
            "scope"
        );
        write_json(&path(data,CHILD),&json!({"id":CHILD,"text":"Branch-specific summary","fingerprint":signature(&Value::Null)})).unwrap();
        desktop.decorate(&mut panel, data);
        let nodes = &mut panel["index"]["nodes"];
        assert!(nodes[0]["summary"].is_null());
        assert_eq!(nodes[1]["summaryStale"], false);
        nodes[1]["latestMessages"] = json!({"user":"a follow-up"});
        desktop.decorate(&mut panel, data);
        assert_eq!(panel["index"]["nodes"][1]["summaryStale"], true);
        clear(data, CHILD).unwrap();
        assert!(saved(data, CHILD).is_none());
    }
}
