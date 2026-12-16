use bandwidthx_common::{Direction, NetworkRule, RuleType};
use rusqlite::{params, Connection, Result};
use std::path::PathBuf;
use std::sync::Mutex;

pub struct Database {
    conn: Mutex<Connection>,
}

fn range_cutoff_timestamp(range: &str) -> Option<String> {
    let now = chrono::Local::now();
    let duration = match range.trim().to_ascii_lowercase().as_str() {
        "hourly" | "1h" => chrono::Duration::hours(1),
        "daily" | "24h" | "1d" => chrono::Duration::hours(24),
        "weekly" | "7d" => chrono::Duration::days(7),
        "monthly" | "30d" => chrono::Duration::days(30),
        _ => return None,
    };
    Some((now - duration).format("%Y-%m-%d %H:%M:%S").to_string())
}

impl Database {
    pub fn new(db_path: PathBuf) -> Result<Self> {
        if let Some(parent) = db_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let conn = Connection::open(db_path)?;
        let db = Database {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> Result<()> {
        let conn = self.conn.lock().unwrap();

        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS rules (
                id TEXT PRIMARY KEY,
                app_name TEXT NOT NULL,
                executable_path TEXT NOT NULL,
                rule_type TEXT NOT NULL,
                direction TEXT NOT NULL,
                limit_bytes_per_sec INTEGER,
                enabled INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS analytics (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                app_name TEXT NOT NULL,
                executable_path TEXT NOT NULL,
                bytes_downloaded INTEGER NOT NULL,
                bytes_uploaded INTEGER NOT NULL,
                timestamp TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_analytics_time ON analytics(timestamp);
            CREATE INDEX IF NOT EXISTS idx_rules_exe ON rules(executable_path);
            "#,
        )?;

        Ok(())
    }

    pub fn get_rules(&self) -> Result<Vec<NetworkRule>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT id, app_name, executable_path, rule_type, direction, limit_bytes_per_sec, enabled, created_at, updated_at FROM rules")?;

        let rule_iter = stmt.query_map([], |row| {
            let rule_type_str: String = row.get(3)?;
            let direction_str: String = row.get(4)?;
            let limit: Option<i64> = row.get(5)?;
            let enabled_int: i32 = row.get(6)?;

            let rule_type = match rule_type_str.as_str() {
                "allow" => RuleType::Allow,
                "block" => RuleType::Block,
                "download_limit" => RuleType::DownloadLimit,
                "upload_limit" => RuleType::UploadLimit,
                "bidirectional_limit" => RuleType::BidirectionalLimit,
                "priority" => RuleType::Priority,
                _ => RuleType::ExclusiveExemption,
            };

            let direction = match direction_str.as_str() {
                "inbound" => Direction::Inbound,
                "outbound" => Direction::Outbound,
                _ => Direction::Both,
            };

            Ok(NetworkRule {
                id: row.get(0)?,
                app_name: row.get(1)?,
                executable_path: row.get(2)?,
                rule_type,
                direction,
                limit_bytes_per_sec: limit.map(|l| l as u64),
                enabled: enabled_int == 1,
                created_at: row.get(7)?,
                updated_at: row.get(8)?,
            })
        })?;

        let mut rules = Vec::new();
        for rule in rule_iter.flatten() {
            rules.push(rule);
        }
        Ok(rules)
    }

    pub fn save_rule(&self, rule: &NetworkRule) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let rule_type_str = match rule.rule_type {
            RuleType::Allow => "allow",
            RuleType::Block => "block",
            RuleType::DownloadLimit => "download_limit",
            RuleType::UploadLimit => "upload_limit",
            RuleType::BidirectionalLimit => "bidirectional_limit",
            RuleType::Priority => "priority",
            RuleType::ExclusiveExemption => "exclusive_exemption",
        };

        let direction_str = match rule.direction {
            Direction::Inbound => "inbound",
            Direction::Outbound => "outbound",
            Direction::Both => "both",
        };

        conn.execute(
            r#"
            INSERT INTO rules (id, app_name, executable_path, rule_type, direction, limit_bytes_per_sec, enabled, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
            ON CONFLICT(id) DO UPDATE SET
                app_name=excluded.app_name,
                executable_path=excluded.executable_path,
                rule_type=excluded.rule_type,
                direction=excluded.direction,
                limit_bytes_per_sec=excluded.limit_bytes_per_sec,
                enabled=excluded.enabled,
                updated_at=excluded.updated_at
            "#,
            params![
                rule.id,
                rule.app_name,
                rule.executable_path,
                rule_type_str,
                direction_str,
                rule.limit_bytes_per_sec.map(|l| l as i64),
                if rule.enabled { 1 } else { 0 },
                rule.created_at,
                rule.updated_at
            ],
        )?;

        Ok(())
    }

    pub fn delete_rule(&self, rule_id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let rows = conn.execute("DELETE FROM rules WHERE id = ?1", params![rule_id])?;
        Ok(rows > 0)
    }

    pub fn log_analytics(
        &self,
        app_name: &str,
        exe_path: &str,
        down_bytes: u64,
        up_bytes: u64,
    ) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        conn.execute(
            "INSERT INTO analytics (app_name, executable_path, bytes_downloaded, bytes_uploaded, timestamp) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![app_name, exe_path, down_bytes as i64, up_bytes as i64, now],
        )?;
        Ok(())
    }

    /// Persists multiple per-application byte deltas in a single SQLite transaction.
    pub fn log_analytics_batch(&self, entries: &[(String, String, u64, u64)]) -> Result<()> {
        if entries.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().unwrap();
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        let tx = conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO analytics (app_name, executable_path, bytes_downloaded, bytes_uploaded, timestamp) VALUES (?1, ?2, ?3, ?4, ?5)",
            )?;
            for (app_name, exe_path, down_bytes, up_bytes) in entries {
                if *down_bytes == 0 && *up_bytes == 0 {
                    continue;
                }
                stmt.execute(params![
                    app_name,
                    exe_path,
                    *down_bytes as i64,
                    *up_bytes as i64,
                    now
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn get_all_settings(&self) -> Result<std::collections::HashMap<String, String>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT key, value FROM settings")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut map = std::collections::HashMap::new();
        for row in rows.flatten() {
            map.insert(row.0, row.1);
        }
        Ok(map)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    /// Aggregates traffic logs within the requested time range (`hourly`, `daily`, `weekly`, `monthly`).
    pub fn get_analytics(&self, range: &str) -> Result<Vec<serde_json::Value>> {
        let conn = self.conn.lock().unwrap();
        let mut res = Vec::new();

        if let Some(cutoff) = range_cutoff_timestamp(range) {
            let mut stmt = conn.prepare(
                r#"
                SELECT app_name, executable_path, SUM(bytes_downloaded), SUM(bytes_uploaded), MAX(timestamp)
                FROM analytics
                WHERE timestamp >= ?1
                GROUP BY app_name, executable_path
                ORDER BY (SUM(bytes_downloaded) + SUM(bytes_uploaded)) DESC
                LIMIT 50
                "#,
            )?;
            let iter = stmt.query_map(params![cutoff], |row| {
                let down: i64 = row.get(2).unwrap_or(0);
                let up: i64 = row.get(3).unwrap_or(0);
                Ok(serde_json::json!({
                    "app_name": row.get::<_, String>(0)?,
                    "executable_path": row.get::<_, String>(1)?,
                    "bytes_downloaded": down as u64,
                    "bytes_uploaded": up as u64,
                    "timestamp": row.get::<_, String>(4).unwrap_or_default(),
                }))
            })?;
            for v in iter.flatten() {
                res.push(v);
            }
        } else {
            let mut stmt = conn.prepare(
                r#"
                SELECT app_name, executable_path, SUM(bytes_downloaded), SUM(bytes_uploaded), MAX(timestamp)
                FROM analytics
                GROUP BY app_name, executable_path
                ORDER BY (SUM(bytes_downloaded) + SUM(bytes_uploaded)) DESC
                LIMIT 50
                "#,
            )?;
            let iter = stmt.query_map([], |row| {
                let down: i64 = row.get(2).unwrap_or(0);
                let up: i64 = row.get(3).unwrap_or(0);
                Ok(serde_json::json!({
                    "app_name": row.get::<_, String>(0)?,
                    "executable_path": row.get::<_, String>(1)?,
                    "bytes_downloaded": down as u64,
                    "bytes_uploaded": up as u64,
                    "timestamp": row.get::<_, String>(4).unwrap_or_default(),
                }))
            })?;
            for v in iter.flatten() {
                res.push(v);
            }
        }

        Ok(res)
    }

    /// Exports analytics rows filtered by the requested time range as RFC 4180 CSV.
    pub fn export_csv_for_range(&self, range: &str) -> Result<String> {
        let conn = self.conn.lock().unwrap();
        let mut csv =
            String::from("Application,ExecutablePath,BytesDownloaded,BytesUploaded,Timestamp\n");

        if let Some(cutoff) = range_cutoff_timestamp(range) {
            let mut stmt = conn.prepare(
                "SELECT app_name, executable_path, bytes_downloaded, bytes_uploaded, timestamp FROM analytics WHERE timestamp >= ?1 ORDER BY id DESC LIMIT 5000",
            )?;
            let mut rows = stmt.query(params![cutoff])?;
            while let Some(row) = rows.next()? {
                let app: String = row.get(0)?;
                let path: String = row.get(1)?;
                let down: i64 = row.get(2)?;
                let up: i64 = row.get(3)?;
                let time: String = row.get(4)?;
                csv.push_str(&format!(
                    "\"{}\",\"{}\",{},{},\"{}\"\n",
                    app.replace('"', "\"\""),
                    path.replace('"', "\"\""),
                    down,
                    up,
                    time
                ));
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT app_name, executable_path, bytes_downloaded, bytes_uploaded, timestamp FROM analytics ORDER BY id DESC LIMIT 5000",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let app: String = row.get(0)?;
                let path: String = row.get(1)?;
                let down: i64 = row.get(2)?;
                let up: i64 = row.get(3)?;
                let time: String = row.get(4)?;
                csv.push_str(&format!(
                    "\"{}\",\"{}\",{},{},\"{}\"\n",
                    app.replace('"', "\"\""),
                    path.replace('"', "\"\""),
                    down,
                    up,
                    time
                ));
            }
        }

        Ok(csv)
    }

    pub fn export_csv(&self) -> Result<String> {
        self.export_csv_for_range("all")
    }

    /// Deletes historical analytics rows older than `retention_days`.
    pub fn prune_old_analytics(&self, retention_days: u32) -> Result<usize> {
        let days = retention_days.max(1) as i64;
        let cutoff = (chrono::Local::now() - chrono::Duration::days(days))
            .format("%Y-%m-%d %H:%M:%S")
            .to_string();
        let conn = self.conn.lock().unwrap();
        let deleted = conn.execute(
            "DELETE FROM analytics WHERE timestamp < ?1",
            params![cutoff],
        )?;
        Ok(deleted)
    }

    /// Clears all stored traffic history logs while preserving user settings and firewall rules.
    pub fn reset_database(&self) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM analytics", [])?;
        let _ = conn.execute("VACUUM", []);
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_analytics_range_filtering_prune_and_reset() {
        let temp_db = std::env::temp_dir().join(format!(
            "test_bw_range_{}.db",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let db = Database::new(temp_db.clone()).expect("init db");

        // Insert one current row and one 10-day-old row
        db.log_analytics("RecentApp", r"C:\RecentApp.exe", 5000, 1000)
            .unwrap();
        let old_ts = (chrono::Local::now() - chrono::Duration::days(10))
            .format("%Y-%m-%d %H:%M:%S")
            .to_string();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO analytics (app_name, executable_path, bytes_downloaded, bytes_uploaded, timestamp) VALUES (?1, ?2, ?3, ?4, ?5)",
                params!["OldApp", r"C:\OldApp.exe", 9999i64, 1111i64, old_ts],
            )
            .unwrap();
        }

        let hourly = db.get_analytics("hourly").unwrap();
        assert_eq!(hourly.len(), 1);
        assert_eq!(hourly[0]["app_name"], "RecentApp");

        let weekly = db.get_analytics("weekly").unwrap();
        assert_eq!(weekly.len(), 1);

        let monthly = db.get_analytics("monthly").unwrap();
        assert_eq!(monthly.len(), 2);

        let csv_daily = db.export_csv_for_range("daily").unwrap();
        assert!(csv_daily.contains("RecentApp"));
        assert!(!csv_daily.contains("OldApp"));

        let pruned = db.prune_old_analytics(7).unwrap();
        assert_eq!(pruned, 1);
        assert_eq!(db.get_analytics("monthly").unwrap().len(), 1);

        assert!(db.reset_database().unwrap());
        assert!(db.get_analytics("monthly").unwrap().is_empty());

        let _ = std::fs::remove_file(temp_db);
    }
}
