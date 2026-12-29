//! Query the newest turn for panel conversations without loading messages.
use super::*;
use rusqlite::OptionalExtension;
use std::time::Duration;

const FRESH_FOR: Duration = Duration::from_secs(15 * 60);

impl CodexAdapter {
    pub fn activity<'a>(&self, ids: impl Iterator<Item = &'a str>) -> Result<Value> {
        let Some(path) = changes::latest_database(&self.home, "thread_history_")? else {
            return Ok(Value::Null);
        };
        let db = changes::read_only(&path)?;
        let mut query = db.prepare(
            "SELECT status, started_at, completed_at FROM thread_turns
             WHERE thread_id = ?1 ORDER BY rollout_ordinal DESC LIMIT 1",
        )?;
        let cutoff = Utc::now().timestamp() - FRESH_FOR.as_secs() as i64;
        let mut activity = Map::new();
        for id in ids {
            let turn = query
                .query_row([id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<i64>>(1)?,
                        row.get::<_, Option<i64>>(2)?,
                    ))
                })
                .optional()?;
            let Some((status, started, None)) = turn else {
                continue;
            };
            if status != "inProgress" {
                continue;
            }
            // Unclosed turns can survive an app crash. File activity alone never starts a badge.
            let recent = started.is_some_and(|time| time >= cutoff)
                || self.cache.iter().any(|(path, entry)| {
                    entry.record.native_id.as_deref() == Some(id)
                        && fs::metadata(path)
                            .and_then(|m| m.modified())
                            .ok()
                            .and_then(|time| time.elapsed().ok())
                            .is_some_and(|age| age < FRESH_FOR)
                });
            activity.insert(
                id.into(),
                json!(if recent { "working" } else { "uncertain" }),
            );
        }
        Ok(Value::Object(activity))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_latest_open_turns_in_the_requested_scope_indicate_work() {
        let dir = tempfile::tempdir().unwrap();
        let db = rusqlite::Connection::open(dir.path().join("thread_history_1.sqlite")).unwrap();
        db.execute_batch("CREATE TABLE thread_turns(thread_id, rollout_ordinal, status, started_at, completed_at);
            INSERT INTO thread_turns VALUES
              ('fresh',1,'inProgress',unixepoch(),NULL),
              ('stale',1,'inProgress',1,NULL),
              ('done',1,'inProgress',unixepoch(),NULL),
              ('done',2,'completed',unixepoch(),unixepoch()),
              ('stop',1,'interrupted',unixepoch(),NULL),
              ('error',1,'failed',unixepoch(),NULL),
              ('closed',1,'inProgress',unixepoch(),unixepoch()),
              ('other',1,'inProgress',unixepoch(),NULL);").unwrap();
        let adapter = CodexAdapter::new(dir.path().into());
        let states = adapter
            .activity(
                [
                    "fresh", "stale", "done", "stop", "error", "closed", "missing",
                ]
                .into_iter(),
            )
            .unwrap();
        assert_eq!(states, json!({"fresh":"working","stale":"uncertain"}));
        db.execute(
            "UPDATE thread_turns SET status='completed' WHERE thread_id='fresh'",
            [],
        )
        .unwrap();
        assert_eq!(adapter.activity(["fresh"].into_iter()).unwrap(), json!({}));
    }
}
