const musePages = "https://muse.ai/*";
const sync = document.querySelector("#sync");
const disconnect = document.querySelector("#disconnect");
const status = document.querySelector("#status");

function render({ connected = false, lastSync, lastError }) {
    sync.textContent = connected ? "Refresh now" : "Connect to Minibar";
    disconnect.hidden = !connected;
    if (lastError) {
        status.textContent = lastError;
    } else if (connected && lastSync) {
        const formatted = new Date(lastSync).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
        status.textContent = `Sent to Minibar at ${formatted}. Refreshes every five minutes.`;
    } else {
        status.textContent = "Shares your quota and reset time with Minibar on this PC.";
    }
}

function busy(isBusy) {
    sync.disabled = isBusy;
    disconnect.disabled = isBusy;
}

sync.addEventListener("click", async () => {
    busy(true);
    status.textContent = "Checking Muse usage…";
    try {
        if (!await chrome.permissions.request({ origins: [musePages] })) {
            status.textContent = "Allow access to muse.ai to connect.";
            return;
        }
        render(await chrome.runtime.sendMessage({ type: "connect" }));
    } catch {
        status.textContent = "Chrome could not start the refresh. Try again.";
    } finally {
        busy(false);
    }
});

disconnect.addEventListener("click", async () => {
    busy(true);
    try {
        render(await chrome.runtime.sendMessage({ type: "disconnect" }));
    } catch {
        status.textContent = "Chrome could not disconnect. Try again.";
    } finally {
        busy(false);
    }
});

render(await chrome.storage.local.get(["connected", "lastSync", "lastError"]));
