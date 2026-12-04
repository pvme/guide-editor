import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEditorGuide } from "./parser/guideParser.js";
import { renderGuide } from "./renderer/guideRenderer.js";
import { getPresetEmbedUrl, loadPresetEmbedMetadata, rewriteLegacyPresetUrls } from "./presetEmbeds.js";

const id = "563964a0-2ddc-47ec-966b-a3f5a3876e37";
const base = `https://storage.googleapis.com/pvmebackend-preset-embeds/embeds/${id}`;
const legacyBase = `https://pvme.io/preset-maker-storage/embeds/${id}`;
const version = "7079b8d4247aedf6d8912b9c1024ac898a7d62bce6f29164d1d8a32deb6660c0";

test("migrates old preset URLs while preserving Markdown, layout, version and line endings", () => {
    const source = `[Preset](<${legacyBase}/4x7/?v=${version}>)\r\nhttps://pvme.io/preset-maker/#/${id}?layout=7x4&v=${version}\rhttps://presets.pvme.io/?id=${id}?layout=4x7\n`;
    const expected = `[Preset](<https://presets.pvme.io/?id=${id}&layout=4x7&v=${version}>)\r\nhttps://presets.pvme.io/?id=${id}&layout=7x4&v=${version}\rhttps://presets.pvme.io/?id=${id}&layout=4x7\n`;
    assert.equal(rewriteLegacyPresetUrls(source), expected);
    assert.equal(rewriteLegacyPresetUrls(expected), expected);
    assert.equal(rewriteLegacyPresetUrls(`https://pvme.io/preset-maker/#/${id}`), `https://presets.pvme.io/?id=${id}`);
    assert.equal(rewriteLegacyPresetUrls(`${legacyBase}/7x4/.`), `https://presets.pvme.io/?id=${id}&layout=7x4.`);
});

test("migration leaves current links, unsupported layouts and unrelated URLs untouched", () => {
    for (const url of [
        `https://presets.pvme.io/?id=${id}&v=8ee3bd27778e`,
        `https://presets.pvme.io/?id=${id}&layout=4x7&v=8ee3bd27778e`,
        `${legacyBase}/9x9/`,
        `https://pvme.io/preset-maker/#/${id}?layout=9x9`,
        `https://example.com/preset-maker/#/${id}`,
        `https://pvme.io/preset-maker-storage/embeds/%2F/7x4/`
    ]) assert.equal(rewriteLegacyPresetUrls(url), url);
});

test("preserves layout and cache version in new and legacy URLs", () => {
    for (const layout of ["7x4", "4x7"]) {
        const embed = `${base}/${layout}/?v=${version}`;
        assert.equal(getPresetEmbedUrl(embed), embed);
        assert.equal(getPresetEmbedUrl(`${legacyBase}/${layout}/?v=${version}`), embed);
        for (const separator of ["?", "&"]) {
            assert.equal(
                getPresetEmbedUrl(`https://presets.pvme.io/?id=${id}${separator}layout=${layout}&v=${version}`),
                embed
            );
        }
    }
    assert.equal(getPresetEmbedUrl(`https://presets.pvme.io?id=${id}`), `${base}/7x4/`);
    assert.equal(getPresetEmbedUrl(`https://presets.pvme.io/?id=${id}&v=8ee3bd27778e`), `${base}/7x4/?v=8ee3bd27778e`);
    assert.equal(getPresetEmbedUrl(`https://presets.pvme.io/?id=${id}&layout=4x7&v=8ee3bd27778e`), `${base}/4x7/?v=8ee3bd27778e`);
    assert.equal(getPresetEmbedUrl(`${base}/4x7`), `${base}/4x7/`);
});

test("rejects unrelated, malformed, and unsupported preset URLs", () => {
    for (const url of [
        "not a URL",
        `https://example.com/?id=${id}`,
        `https://presets.pvme.io.evil.test/?id=${id}`,
        "https://presets.pvme.io/?id=",
        `https://presets.pvme.io/?id=${id}&layout=9x9`,
        `https://presets.pvme.io/?id=${id}%2Fother`,
        `${base}/9x9/`,
        `ftp://presets.pvme.io/?id=${id}`
    ]) assert.equal(getPresetEmbedUrl(url), null, url);
});

test("tries static GCP metadata before legacy Pages and preserves layout and version", async () => {
    const requests = [];
    await assert.rejects(loadPresetEmbedMetadata(`${base}/4x7/?v=${version}`, {
        fetcher: async url => {
            requests.push(url);
            return new Response(null, { status: 404 });
        }
    }), /Preset preview is unavailable/);
    assert.deepEqual(requests, [`${base}/4x7/?v=${version}`, `${legacyBase}/4x7/?v=${version}`]);
});

test("aborting a preview does not start a legacy fallback request", async () => {
    const controller = new AbortController();
    let requests = 0;
    await assert.rejects(loadPresetEmbedMetadata(`${base}/7x4/`, {
        signal: controller.signal,
        fetcher: async (_url, { signal }) => {
            requests++;
            assert.equal(signal, controller.signal);
            controller.abort();
            throw signal.reason;
        }
    }), { name: 'AbortError' });
    assert.equal(requests, 1);
});

test("captures new and legacy Markdown preset links while respecting embed suppression", async () => {
    const attachments = source => renderGuide(parseEditorGuide(source)).flatMap(message => message.lineMap).filter(part => part.type === "attachment").map(part => part.url);
    for (const url of [
        `${base}/7x4/?v=${version}`,
        `${base}/4x7/?v=${version}`,
        `${legacyBase}/7x4/?v=${version}`,
        `https://presets.pvme.io/?id=${id}?layout=4x7`,
        `https://presets.pvme.io/?id=${id}&layout=7x4`
    ]) {
        assert.deepEqual(attachments(`[Preset](${url})`), [url]);
        assert.deepEqual(attachments(url), [url]);
        assert.deepEqual(attachments(`[Preset](<${url}>)`), []);
    }
    assert.deepEqual(attachments("[Other](https://example.com/)"), []);
});
