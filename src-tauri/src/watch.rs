//! Small trailing-edge debouncer for filesystem watcher callbacks.
//!
//! `notify` delivers bursts of events (editors write temp files, rename, and
//! touch metadata). The watcher callback only signals; one worker thread waits
//! for the burst to go quiet and then runs the action exactly once. The worker
//! exits when the returned sender (owned by the watcher callback) is dropped,
//! i.e. when the watcher itself is dropped.

use std::sync::mpsc::{RecvTimeoutError, SyncSender, sync_channel};
use std::time::Duration;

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
                loop {
                    match receiver.recv_timeout(window) {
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
}
