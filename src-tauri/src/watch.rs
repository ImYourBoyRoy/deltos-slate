//! Small trailing-edge debouncer for filesystem watcher callbacks.
//!
//! `notify` delivers bursts of events (editors write temp files, rename, and
//! touch metadata). The watcher callback only signals; one worker thread waits
//! for the burst to go quiet and then runs the action exactly once. The worker
//! exits when the returned sender (owned by the watcher callback) is dropped,
//! i.e. when the watcher itself is dropped.

use std::sync::mpsc::{RecvTimeoutError, SyncSender, sync_channel};
use std::time::{Duration, Instant};

/// A burst that never goes quiet (a log or generated file rewritten every few
/// milliseconds) must still be reported; the action runs at the latest this
/// many debounce windows after the burst began.
const MAX_BURST_WINDOWS: u32 = 10;

pub(crate) fn debounce(
    name: &str,
    window: Duration,
    mut action: impl FnMut() + Send + 'static,
) -> std::io::Result<SyncSender<()>> {
    let (sender, receiver) = sync_channel::<()>(1);
    std::thread::Builder::new()
        .name(name.to_owned())
        .spawn(move || {
            while receiver.recv().is_ok() {
                let burst_started = Instant::now();
                loop {
                    match receiver.recv_timeout(window) {
                        Ok(()) if burst_started.elapsed() >= window * MAX_BURST_WINDOWS => break,
                        Ok(()) => continue,
                        Err(RecvTimeoutError::Disconnected) => {
                            // The watcher is gone; deliver the final burst.
                            action();
                            return;
                        }
                        Err(RecvTimeoutError::Timeout) => break,
                    }
                }
                action();
            }
        })?;
    Ok(sender)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn a_burst_of_signals_runs_the_action_once_and_later_bursts_run_again() {
        let count = Arc::new(AtomicUsize::new(0));
        let observed = Arc::clone(&count);
        let sender = debounce("test-debounce", Duration::from_millis(60), move || {
            observed.fetch_add(1, Ordering::SeqCst);
        })
        .unwrap();
        for _ in 0..20 {
            let _ = sender.try_send(());
            std::thread::sleep(Duration::from_millis(5));
        }
        std::thread::sleep(Duration::from_millis(250));
        assert_eq!(count.load(Ordering::SeqCst), 1);
        let _ = sender.try_send(());
        std::thread::sleep(Duration::from_millis(250));
        assert_eq!(count.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn a_burst_that_never_goes_quiet_is_still_reported() {
        let count = Arc::new(AtomicUsize::new(0));
        let observed = Arc::clone(&count);
        let sender = debounce(
            "test-debounce-continuous",
            Duration::from_millis(40),
            move || {
                observed.fetch_add(1, Ordering::SeqCst);
            },
        )
        .unwrap();
        // Signals arrive faster than the window for far longer than the cap.
        let started = Instant::now();
        while started.elapsed() < Duration::from_millis(1500) {
            let _ = sender.try_send(());
            std::thread::sleep(Duration::from_millis(8));
        }
        assert!(
            count.load(Ordering::SeqCst) >= 1,
            "the action must run during a continuous burst, not only after it"
        );
    }
}
