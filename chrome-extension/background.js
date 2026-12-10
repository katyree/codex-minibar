importScripts("muse.js");

const host = "com.katyree.codex_minibar_muse";
const musePages = "https://muse.ai/*";
const museHome = "https://muse.ai/";
const refreshAlarm = "refresh-muse-quota";
const refreshMinutes = 15;
const refreshFailed = { lastError: "Refresh failed. Try again." };
const disconnectFailed = { lastError: "Disconnect failed. Try again." };
let cachedAction;
let queue = Promise.resolve();

function enqueue(action) {
    const pending = queue.then(action);
    queue = pending.catch(() => {});
    return pending;
}

async function sendToMinibar(message) {
    let reply;
    try {
        reply = await chrome.runtime.sendNativeMessage(host, message);
    } catch {
        throw new Error("Could not reach Minibar. Open the app and check its Muse Chrome setup.");
    }
    if (reply?.ok !== true) {
        throw new Error(reply?.error || "Minibar did not accept the Muse update.");
    }
}

async function loadMuseQuota() {
    const tabs = await chrome.tabs.query({ url: musePages });
    const existing = tabs.find(tab => tab.active) ?? tabs[0];
    const temporary = existing ? null : await chrome.tabs.create({ url: museHome, active: false });
    const tabId = (existing ?? temporary).id;

    try {
        if (temporary && temporary.status !== "complete") {
            await waitForTab(tabId);
        }
        const [injection] = await chrome.scripting.executeScript({
            target: { tabId },
            func: readMuseQuota,
            args: [cachedAction ?? null]
        });
        return injection?.result;
    } finally {
        if (temporary) {
            // Leave the tab alone if the user switched to it.
            const tab = await chrome.tabs.get(tabId).catch(() => null);
            if (tab && !tab.active && (tab.url ?? tab.pendingUrl)?.startsWith(museHome)) {
                await chrome.tabs.remove(tabId).catch(() => {});
            }
        }
    }
}

function waitForTab(tabId) {
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => finish(new Error("Muse took too long to load. Try again.")), 15_000);
        const onUpdated = (id, change) => {
            if (id === tabId && change.status === "complete") {
                finish();
            }
        };
        function finish(error) {
            clearTimeout(timeout);
            chrome.tabs.onUpdated.removeListener(onUpdated);
            if (error) {
                reject(error);
            } else {
                resolve();
            }
        }
        chrome.tabs.onUpdated.addListener(onUpdated);
        chrome.tabs.get(tabId).then(tab => {
            if (tab.status === "complete") {
                finish();
            }
        }, finish);
    });
}

async function refresh(connect) {
    const { connected = false, lastSync } = await chrome.storage.local.get(["connected", "lastSync"]);
    if (!connect && !connected) {
        return { connected: false };
    }
    try {
        const result = await loadMuseQuota();
        if (!result || result.error) {
            throw new Error(result?.error ?? "Muse did not return a quota. Reload the Muse tab and try again.");
        }
        cachedAction = result.action;
        await sendToMinibar({
            type: "quota",
            percentUsed: result.percentUsed,
            resetsAt: result.resetsAt
        });
        const now = Date.now();
        await chrome.storage.local.set({ connected: true, lastSync: now, lastError: "" });
        await startAlarm();
        return { connected: true, lastSync: now };
    } catch (error) {
        await chrome.storage.local.set({ lastError: error.message });
        return { connected, lastSync, lastError: error.message };
    }
}

async function disconnect() {
    await chrome.alarms.clear(refreshAlarm);
    await chrome.storage.local.remove(["connected", "lastSync", "lastError"]);
    cachedAction = undefined;
    await chrome.permissions.remove({ origins: [musePages] });
    try {
        await sendToMinibar({ type: "disconnect" });
        return { connected: false };
    } catch (error) {
        return { connected: false, lastError: error.message };
    }
}

async function startAlarm() {
    const existingAlarm = await chrome.alarms.get(refreshAlarm);
    if (existingAlarm?.periodInMinutes !== refreshMinutes) {
        await chrome.alarms.create(refreshAlarm, { periodInMinutes: refreshMinutes });
    }
}

function resume() {
    void enqueue(async () => {
        if ((await chrome.storage.local.get("connected")).connected) {
            await startAlarm();
            await refresh(false);
        }
    }).catch(() => {});
}

chrome.runtime.onStartup.addListener(resume);
chrome.runtime.onInstalled.addListener(resume);

chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === refreshAlarm) {
        void enqueue(() => refresh(false)).catch(() => {});
    }
});

chrome.permissions.onRemoved.addListener(permissions => {
    if (permissions.origins?.includes(musePages)) {
        void enqueue(async () => {
            if ((await chrome.storage.local.get("connected")).connected) {
                await disconnect();
            }
        }).catch(() => {});
    }
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (sender.url !== chrome.runtime.getURL("popup.html")) {
        return false;
    }
    switch (request?.type) {
        case "connect":
            void enqueue(() => refresh(true)).then(sendResponse, () => sendResponse(refreshFailed));
            return true;
        case "disconnect":
            void enqueue(disconnect).then(sendResponse, () => sendResponse(disconnectFailed));
            return true;
        default:
            return false;
    }
});
