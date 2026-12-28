//! Chrome owns the Muse login. The native host accepts quota numbers only.

use std::{
    ffi::OsStr,
    io::{self, Read, Write},
    sync::Mutex,
};

use anyhow::{Context, Result, ensure};
use chrono::{DateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use windows_sys::Win32::System::Registry::HKEY_CURRENT_USER;

use crate::{
    platform::win32::RegKey,
    quota::limits::{LimitWindow, RateLimits},
};

const EXTENSION_ORIGIN: &str = "chrome-extension://cbkmeoeeicekkfbmlmihpmoomdkgkbfd/";
const HOST_KEY: &str =
    r"Software\Google\Chrome\NativeMessagingHosts\com.katyree.codex_minibar_muse";
const MAX_MESSAGE_BYTES: usize = 1024;
// Chrome refreshes every 15 minutes. Allow five more for a delayed alarm or a slow Muse tab.
const MAX_SAMPLE_AGE: TimeDelta = TimeDelta::minutes(20);
pub(crate) const SOURCE_NAME: &str = "Muse · Chrome";
static LATEST: Mutex<Option<RateLimits>> = Mutex::new(None);

pub(crate) fn registered() -> bool {
    RegKey::open(HKEY_CURRENT_USER, HOST_KEY)
        .and_then(|key| key.string(""))
        .is_some_and(|manifest| std::path::Path::new(&manifest).is_file())
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Message {
    Quota {
        percent_used: f64,
        resets_at: Option<i64>,
    },
    Disconnect,
}

impl Message {
    fn into_limits(self, sampled_at: DateTime<Utc>) -> Result<Option<RateLimits>> {
        let Self::Quota {
            percent_used,
            resets_at,
        } = self
        else {
            return Ok(None);
        };
        ensure!(
            (0.0..=100.0).contains(&percent_used),
            "Invalid Muse usage percentage."
        );
        let resets_at = resets_at
            .map(|seconds| DateTime::from_timestamp(seconds, 0).context("Invalid Muse reset time."))
            .transpose()?;
        Ok(Some(RateLimits {
            secondary: LimitWindow {
                used_percent: Some(percent_used.round() as u8),
                resets_at,
                duration_minutes: Some(7 * 24 * 60),
            },
            plan_type: Some(SOURCE_NAME.into()),
            sampled_at,
            ..RateLimits::default()
        }))
    }
}

pub(crate) fn accept(message: Message) -> Result<()> {
    let mut latest = LATEST.lock().unwrap_or_else(|error| error.into_inner());
    *latest = message.into_limits(Utc::now())?;
    Ok(())
}

pub(super) fn quota() -> Result<RateLimits> {
    LATEST
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .as_ref()
        .filter(|limits| is_fresh(limits.sampled_at, Utc::now()))
        .cloned()
        .context("Sign in to Muse in Chrome and refresh the Minibar extension.")
}

fn is_fresh(sampled_at: DateTime<Utc>, now: DateTime<Utc>) -> bool {
    now.signed_duration_since(sampled_at) < MAX_SAMPLE_AGE
}

pub fn is_native_request() -> bool {
    std::env::args_os().nth(1).is_some_and(|arg| {
        arg.to_str()
            .is_some_and(|origin| origin.starts_with("chrome-extension://"))
    })
}

pub fn run_native_host() -> i32 {
    if std::env::args_os().nth(1).as_deref() != Some(OsStr::new(EXTENSION_ORIGIN)) {
        return 1;
    }
    let result = read_message(&mut io::stdin().lock())
        .and_then(crate::surfaces::streamdeck::send_muse_chrome);
    let response = match result {
        Ok(()) => serde_json::json!({"ok": true}),
        Err(error) => serde_json::json!({"ok": false, "error": error.to_string()}),
    };
    i32::from(write_response(&mut io::stdout().lock(), response).is_err())
}

fn read_message(input: &mut impl Read) -> Result<Message> {
    let mut prefix = [0; 4];
    input
        .read_exact(&mut prefix)
        .context("Could not read the Chrome message.")?;
    let length = u32::from_ne_bytes(prefix) as usize;
    ensure!(
        (1..=MAX_MESSAGE_BYTES).contains(&length),
        "Invalid Chrome message length."
    );
    let mut payload = vec![0; length];
    input
        .read_exact(&mut payload)
        .context("Could not read the Chrome message.")?;
    serde_json::from_slice(&payload).map_err(|_| anyhow::anyhow!("Invalid Muse Chrome message."))
}

fn write_response(output: &mut impl Write, response: serde_json::Value) -> io::Result<()> {
    let payload = serde_json::to_vec(&response)?;
    output.write_all(&(payload.len() as u32).to_ne_bytes())?;
    output.write_all(&payload)?;
    output.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quota_stays_fresh_through_the_chrome_refresh_and_expires_if_it_is_missed() {
        let sampled_at = DateTime::from_timestamp(1792281600, 0).unwrap();
        let expires_at = sampled_at + TimeDelta::minutes(20);
        assert!(is_fresh(sampled_at, sampled_at + TimeDelta::minutes(15)));
        assert!(is_fresh(sampled_at, expires_at - TimeDelta::seconds(1)));
        assert!(!is_fresh(sampled_at, expires_at));
    }

    #[test]
    fn native_message_yields_only_muse_quota_and_rejects_extra_fields() {
        let decode = |json: &[u8]| {
            let frame = [(json.len() as u32).to_ne_bytes().as_slice(), json].concat();
            read_message(&mut frame.as_slice())
        };
        let now = DateTime::from_timestamp(1792281600, 0).unwrap();
        let limits = decode(br#"{"type":"quota","percentUsed":17.5,"resetsAt":1792281600}"#)
            .unwrap()
            .into_limits(now)
            .unwrap()
            .unwrap();
        assert_eq!(limits.secondary.used_percent, Some(18));
        assert_eq!(limits.secondary.resets_at, Some(now));
        assert_eq!(limits.sampled_at, now);
        assert!(decode(br#"{"type":"quota","percentUsed":5,"cookie":"test fixture"}"#).is_err());
        let oversized = ((MAX_MESSAGE_BYTES + 1) as u32).to_ne_bytes();
        assert!(read_message(&mut oversized.as_slice()).is_err());
    }
}
