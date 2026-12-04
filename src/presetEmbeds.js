const EMBED_BASE = "https://storage.googleapis.com/pvmebackend-preset-embeds/embeds/";
const LEGACY_EMBED_BASE = "https://pvme.io/preset-maker-storage/embeds/";
const PRESET_ID = /^[a-z0-9_-]+$/i;
const LAYOUTS = ["7x4", "4x7"];

export function rewriteLegacyPresetUrls(text) {
    return text.replace(/https?:\/\/[^\s<>"'\)\]\\]+/g, candidate => {
        const raw = candidate.replace(/[.,!;:]+$/, "");
        try {
            let parsed = new URL(raw);
            let id, layout;
            let makerLink = false;
            if (parsed.hostname === "pvme.io" && parsed.pathname === "/preset-maker/" && parsed.hash.startsWith("#/")) {
                makerLink = true;
                parsed = new URL(`https://presets.pvme.io/?id=${parsed.hash.slice(2).replace(/\?/g, "&")}`);
            }
            if (parsed.hostname === "presets.pvme.io" && parsed.pathname === "/") {
                // Current share links already use the desired format.
                if (!makerLink && !parsed.search.slice(1).includes("?")) return candidate;
                parsed.search = parsed.search.replace(/\?/g, (match, offset) => offset === 0 ? match : "&");
                id = parsed.searchParams.get("id");
                layout = parsed.searchParams.get("layout");
            } else {
                const embed = getPresetEmbedUrl(parsed.href);
                if (!embed) return candidate;
                const parts = new URL(embed).pathname.split("/");
                id = parts.at(-3);
                layout = parts.at(-2);
            }
            if (!id || !PRESET_ID.test(id) || (layout && !LAYOUTS.includes(layout))) return candidate;
            const params = new URLSearchParams({ id });
            if (layout) params.set("layout", layout);
            for (const [key, value] of parsed.searchParams) {
                if (!["id", "layout"].includes(key)) params.append(key, value);
            }
            return `https://presets.pvme.io/?${params}${candidate.slice(raw.length)}`;
        } catch {
            return candidate;
        }
    });
}

// Fetch static metadata directly: the share endpoint's redirects do not allow CORS.
export function getPresetEmbedUrl(rawUrl) {
    try {
        const parsed = new URL(rawUrl);
        if (!["http:", "https:"].includes(parsed.protocol)) return null;

        if (parsed.hostname === "pvme.io") {
            const match = parsed.pathname.match(/^\/preset-maker-storage\/embeds\/([^/]+)\/(7x4|4x7)\/?$/);
            if (!match || !PRESET_ID.test(match[1])) return null;
            return `${EMBED_BASE}${match[1]}/${match[2]}/${parsed.search}`;
        }

        if (parsed.origin === "https://storage.googleapis.com") {
            const match = parsed.pathname.match(/^\/pvmebackend-preset-embeds\/embeds\/([^/]+)\/(7x4|4x7)\/?$/);
            if (!match || !PRESET_ID.test(match[1])) return null;
            return `${EMBED_BASE}${match[1]}/${match[2]}/${parsed.search}`;
        }

        if (parsed.hostname !== "presets.pvme.io" || parsed.pathname !== "/") return null;

        // Older guides also use a second '?' before layout instead of '&'.
        const params = new URLSearchParams(parsed.search.slice(1).replace(/\?/g, "&"));
        const id = params.get("id");
        const layout = params.get("layout") || "7x4";
        if (!id || !PRESET_ID.test(id) || !LAYOUTS.includes(layout)) return null;

        const version = params.get("v");
        const search = version ? `?${new URLSearchParams({ v: version })}` : "";
        return `${EMBED_BASE}${id}/${layout}/${search}`;
    } catch {
        return null;
    }
}

export async function loadPresetEmbedMetadata(embedUrl, { signal, fetcher = fetch } = {}) {
    // Presets not republished under GCP can still have their metadata on Pages.
    for (const url of [embedUrl, embedUrl.replace(EMBED_BASE, LEGACY_EMBED_BASE)]) {
        try {
            const response = await fetcher(url, { signal });
            if (!response.ok) throw new Error("Preset preview is unavailable");
            return readPresetEmbedMetadata(await response.text(), response.url || url);
        } catch (error) {
            if (signal?.aborted || url.startsWith(LEGACY_EMBED_BASE)) throw error;
        }
    }
}

export function readPresetEmbedMetadata(html, embedUrl) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const title = doc.querySelector('meta[property="og:title"]')?.content || "PvME Preset";
    const image = doc.querySelector('meta[property="og:image"]')?.content;
    if (!image) throw new Error("Preset preview image is missing");

    const imageUrl = new URL(image, embedUrl);
    // Published metadata can use HTTP even though the images support HTTPS.
    if (imageUrl.protocol === "http:") imageUrl.protocol = "https:";
    if (imageUrl.protocol !== "https:") throw new Error("Invalid preset preview image");

    return { title, imageUrl: imageUrl.href };
}
