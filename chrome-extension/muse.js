// Chrome runs this function in the Muse tab's isolated extension world.
// Keep its dependencies inside the function so executeScript can serialize it.
async function readMuseQuota(cachedAction) {
    if (location.origin !== "https://muse.ai") {
        return { error: "Open muse.ai in this Chrome profile, then refresh." };
    }

    const maxBytes = 8 * 1024 * 1024;
    const signal = AbortSignal.timeout(25_000);
    const actionPattern = /^[0-9a-f]{40,128}$/;
    const discoveryError = "Muse changed its usage page. Update the extension and try again.";
    const sessionError = "Sign in at muse.ai in this Chrome profile, then refresh.";

    async function read(path, options) {
        const response = await fetch(path, {
            credentials: "same-origin",
            redirect: "manual",
            signal,
            ...options
        });
        const reader = response.body?.getReader();
        if (!reader) {
            return { response, text: "" };
        }

        const decoder = new TextDecoder();
        let bytes = 0;
        let text = "";
        for (;;) {
            const { value, done } = await reader.read();
            if (done) {
                return { response, text: text + decoder.decode() };
            }
            bytes += value.length;
            if (bytes > maxBytes) {
                await reader.cancel();
                throw new Error(discoveryError);
            }
            text += decoder.decode(value, { stream: true });
        }
    }

    function chunkPaths(text) {
        const paths = text.match(/static\/(?:immutable\/)?chunks\/[\w~.-]+\.js/g) ?? [];
        return [...new Set(paths)].map(path => "/_next/" + path);
    }

    function actionIn(text) {
        return /"([0-9a-f]{40,128})",[^"]{0,200}"fetchSubscriptionAction"/.exec(text)?.[1];
    }

    async function discoverAction() {
        const { response, text: page } = await read("/");
        if (response.type === "opaqueredirect" || response.status === 401 || response.status === 403) {
            return null;
        }
        if (!response.ok) {
            throw new Error("Muse is unavailable. Try again in a moment.");
        }

        // Next.js loads the Settings module and its subscription action lazily.
        const loadedScripts = Array.from(document.scripts, script => script.src).join("\n");
        const loadedResources = performance.getEntriesByType("resource").map(entry => entry.name).join("\n");
        const paths = chunkPaths([loadedScripts, loadedResources, page].join("\n"));
        let chunks = "";
        for (const path of paths.slice(0, 96)) {
            const { response, text } = await read(path, { credentials: "omit" });
            if (!response.ok) {
                continue;
            }
            const directAction = actionIn(text);
            if (directAction) {
                return directAction;
            }
            chunks += "\n" + text;
            if (chunks.length > maxBytes) {
                break;
            }
            const settings = /\.A\((\d+)\)\.then\(\(\{[^}]*Settings/.exec(chunks);
            if (!settings) {
                continue;
            }
            const loader = new RegExp(
                String.raw`[{,\[]${settings[1]},\w+=>\{\w+\.v\(\w+=>Promise.all\(\[([^\]]*)`
            ).exec(chunks);
            const paths = chunkPaths(loader?.[1] ?? "");
            if (paths.length === 0) {
                continue;
            }
            for (const settingsPath of paths.slice(0, 32)) {
                const { response, text } = await read(settingsPath, { credentials: "omit" });
                const action = actionIn(text);
                if (response.ok && action) {
                    return action;
                }
            }
            break;
        }
        throw new Error(discoveryError);
    }

    async function requestQuota(action) {
        const { response, text } = await read("/", {
            method: "POST",
            headers: {
                "Accept": "text/x-component",
                "Content-Type": "text/plain;charset=UTF-8",
                "Next-Action": action
            },
            body: '[{"includeAgreement":false}]'
        });
        if (response.status === 404 && /server action not found/i.test(text)) {
            return null;
        }
        if (response.type === "opaqueredirect" || response.status === 401 || response.status === 403) {
            return { error: sessionError };
        }
        if (response.status === 429) {
            return { error: "Muse is rate limiting refreshes. Try again in a moment." };
        }
        if (!response.ok) {
            return { error: "Muse is unavailable. Try again in a moment." };
        }

        for (const line of text.split("\n")) {
            const colon = line.indexOf(":");
            if (colon < 1 || !/^[0-9a-f]+$/i.test(line.slice(0, colon))) {
                continue;
            }
            let row;
            try {
                row = JSON.parse(line.slice(colon + 1));
            } catch {
                continue;
            }
            const usage = row?.subscription?.usage;
            const percentUsed = usage?.percentUsed;
            const resetsAt = usage?.resetsAt;
            if (row?.success === true && Number.isFinite(percentUsed) && percentUsed >= 0 && percentUsed <= 100) {
                return {
                    percentUsed,
                    resetsAt: Number.isSafeInteger(resetsAt) && resetsAt > 0 ? resetsAt : null,
                    action
                };
            }
        }
        return { error: "Muse returned no weekly quota. Check your sign-in and plan on muse.ai." };
    }

    try {
        // Let Chrome attach the existing session without reading its credentials.
        // The auth response can contain an access token, so discard it unread.
        const auth = await fetch("/api/auth/check", {
            method: "POST",
            headers: { "Accept": "application/json" },
            body: "",
            cache: "no-store",
            credentials: "same-origin",
            redirect: "manual",
            signal
        });
        await auth.body?.cancel();
        if (auth.type === "opaqueredirect" || auth.status === 401 || auth.status === 403) {
            return { error: sessionError };
        }
        if (!auth.ok) {
            return { error: "Muse could not check your sign-in. Try again in a moment." };
        }

        if (actionPattern.test(cachedAction ?? "")) {
            const quota = await requestQuota(cachedAction);
            if (quota) {
                return quota;
            }
        }
        const action = await discoverAction();
        if (!action) {
            return { error: sessionError };
        }
        return await requestQuota(action) ?? { error: discoveryError };
    } catch (error) {
        const known = [discoveryError, "Muse is unavailable. Try again in a moment."];
        return {
            error: known.includes(error.message)
                ? error.message
                : "Muse could not be reached. Check the Muse tab and try again."
        };
    }
}
