const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("the classic worker refreshes without an open Muse tab and sends only quota", async () => {
    const sent = [];
    const tabActions = [];
    const alarmChanges = [];
    let existingAlarm;
    let handleMessage;
    const popupUrl = "chrome-extension://test/popup.html";
    const context = vm.createContext({
        importScripts(script) {
            assert.equal(script, "muse.js");
            vm.runInContext(fs.readFileSync(path.join(__dirname, script), "utf8"), context);
        },
        chrome: {
            runtime: {
                getURL: () => popupUrl,
                onStartup: { addListener() {} },
                onInstalled: { addListener() {} },
                onMessage: { addListener(listener) { handleMessage = listener; } },
                sendNativeMessage(host, message) {
                    sent.push({ host, message });
                    return { ok: true };
                }
            },
            permissions: { onRemoved: { addListener() {} } },
            alarms: {
                get(name) {
                    assert.equal(name, "refresh-muse-quota");
                    return existingAlarm;
                },
                create(name, options) {
                    alarmChanges.push({ name, periodInMinutes: options.periodInMinutes });
                    existingAlarm = options;
                },
                onAlarm: { addListener() {} }
            },
            storage: { local: { get: () => ({}), set() {} } },
            tabs: {
                query: () => [],
                create(options) {
                    tabActions.push({ create: options });
                    return { id: 1, status: "complete" };
                },
                get: () => Promise.resolve({ id: 1, active: false, url: "https://muse.ai/" }),
                remove(id) {
                    tabActions.push({ remove: id });
                    return Promise.resolve();
                }
            },
            scripting: {
                executeScript({ func }) {
                    assert.equal(func.name, "readMuseQuota");
                    return [{ result: { percentUsed: 0, resetsAt: 1792281600, action: "fixture" } }];
                }
            }
        }
    });
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "manifest.json"), "utf8"));
    assert.notEqual(manifest.background.type, "module");
    vm.runInContext(fs.readFileSync(path.join(__dirname, manifest.background.service_worker), "utf8"), context);
    const result = await new Promise(resolve => handleMessage({ type: "connect" }, { url: popupUrl }, resolve));
    assert.equal(result.connected, true);
    assert.deepEqual(JSON.parse(JSON.stringify(tabActions)), [
        { create: { url: "https://muse.ai/", active: false } },
        { remove: 1 }
    ]);
    assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{
        host: "com.katyree.codex_minibar_muse",
        message: { type: "quota", percentUsed: 0, resetsAt: 1792281600 }
    }]);
    const alarm = { name: "refresh-muse-quota", periodInMinutes: 15 };
    assert.deepEqual(alarmChanges, [alarm]);

    existingAlarm = { periodInMinutes: 5 };
    const refreshNow = () => new Promise(resolve => handleMessage({ type: "connect" }, { url: popupUrl }, resolve));
    await refreshNow();
    assert.deepEqual(alarmChanges, [alarm, alarm]);

    await refreshNow();
    assert.deepEqual(alarmChanges, [alarm, alarm]);
});

test("Muse usage discovery follows the current immutable chunk paths", async () => {
    const action = "a".repeat(40);
    const routes = new Map([
        ["/api/auth/check", "{}"],
        ["/_next/static/immutable/chunks/app.js",
            'i.A(42).then(({Settings})=>Settings),42,e=>{e.v(t=>Promise.all(["static/immutable/chunks/settings.js"].map(t=>e.l(t))))}'],
        ["/_next/static/immutable/chunks/settings.js", `"${action}",null,"fetchSubscriptionAction"`]
    ]);
    const context = vm.createContext({
        AbortSignal, TextDecoder,
        location: { origin: "https://muse.ai" },
        document: { scripts: [] },
        performance: { getEntriesByType: () => [] },
        fetch(requestPath, options) {
            if (requestPath === "/" && options.method === "POST") {
                assert.equal(options.headers["Next-Action"], action);
                return new Response('1:{"success":true,"subscription":{"usage":{"percentUsed":0,"resetsAt":1792281600}}}');
            }
            if (requestPath === "/") {
                return new Response('<script src="/_next/static/immutable/chunks/app.js"></script>');
            }
            assert.ok(routes.has(requestPath), requestPath);
            return new Response(routes.get(requestPath));
        }
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, "muse.js"), "utf8"), context);
    const result = await vm.runInContext("readMuseQuota(null)", context);
    assert.equal(result.error, undefined);
    assert.equal(result.percentUsed, 0);
    assert.equal(result.resetsAt, 1792281600);
});
