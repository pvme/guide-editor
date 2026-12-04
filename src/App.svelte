<script>
  import DiscordView from "./components/discordView/DiscordView.svelte";
  import ErrorView from "./components/errorView/ErrorView.svelte";
  import Toolbar from "./components/toolbar/Toolbar.svelte";

  import { EditorState } from "@codemirror/state";
  import { exactDocument, exactLineSeparator } from './codemirror/exactDocument.js';
  import { captureGuideLoad } from './contributorSource.js';
  import { rewriteLegacyPresetUrls } from './presetEmbeds.js';
  import { EditorView } from "@codemirror/view";
  import { onMount, onDestroy, tick } from "svelte";
  import { get } from "svelte/store";

  import { activeDraft, authUser, drafts, getDraftTitle, loadedGuide, reviewSession, text, editorSettings, normalizeEditorSettings } from "./stores";
  import { populateConstants, pvmeSpreadsheet, knownEmojiIds } from "./pvmeSettings";
  import { findGuideFromParam, loadGuideText } from "./components/GuideLoadModal.js";
  import { completeGithubDevLogin, getAuthenticatedUser } from "./guidePrApi";
  import { validateGuideStyle } from "./syntax/style";
  import { parseEditorGuide, parserIssues } from "./parser/guideParser.js";
  import GuideLoadModal from "./components/GuideLoadModal.svelte";
  import GuideSearch from "./components/toolbar/GuideSearch.svelte";
  import { setEditorIssuesEffect } from "./codemirror/errorGutter.js";
  import {
    pvmeExtensions,
    commandDispatch,
    SyncEngineFacet
  } from "./codemirror/pvmeExtensions.js";
  import { reconfigureEditorSettings } from "./codemirror/editorSettings.js";
  import { reviewDiffCompartment, reviewDiffExtension, diffLines } from './codemirror/reviewDiff.js';

  import {
    getMessageAtEditorLine,
    scrollPreviewToMessage,
    highlightPreviewMessage,
    scrollEditorToMessage,
    highlightEditorMessage
  } from "./codemirror/messageSync.js";

  let editor;
  let inputEl;
  $: reviewBase = $loadedGuide?.source === 'review-pr' ? $reviewSession?.file?.baseContent : null;
  $: reviewChanges = typeof reviewBase === 'string' ? diffLines(reviewBase, validText) : null;
  $: if (editor) editor.dispatch({ effects: reviewDiffCompartment.reconfigure(reviewDiffExtension(reviewBase)) });

  let currentMessages = [];
  let currentOffsets = [];

  let validText = "";
  let spreadsheetData = null;
  let emojiIds = null;
  const constantsPromise = populateConstants().then(() => {
    spreadsheetData = pvmeSpreadsheet;
    emojiIds = knownEmojiIds;
  });
  $: guideDocument = parseEditorGuide(validText);
  let showView = true;
  let scrollBottom = false;

  let syncEngine = null;

  let showGuideModal = false;
  let pendingGuide = null;
  let showGuideSearch = false;
  let showSubmitPrModal = false;
  let showReviewPrModal = false;
  let reviewPrModal;
  let submitPrModal;
  // Load optional PR UI once and retain its instance across open/close cycles.
  $: if (showReviewPrModal) reviewPrModal ??= import("./components/toolbar/ReviewPrModal.svelte");
  $: if (showSubmitPrModal) submitPrModal ??= import("./components/toolbar/SubmitPrModal.svelte");
  let loginRequestId = 0;
  let loginSubmitAfter = false;
  let pendingSubmitAfterAuth = false;
  let submitAuthError = "";
  let errorViewFlashKey = 0;
  let guideLoadStatus = "idle";
  let guideLoadError = "";
  let guideNotice = "";
  let showNewDraftConfirm = false;
  let draftToRename = null;
  let renameDraftValue = "";
  let draftToDelete = null;
  let removeGlobalKeydown = null;
  let activeEditorLine = 1;
  let confirmedTrailingWhitespaceLines = new Set();
  let removeEditorSettingsSubscription = null;
  let removeActiveDraftSubscription = null;
  let removeTextSubscription = null;
  let removeLoadedGuideSubscription = null;
  let currentEditorSettings = normalizeEditorSettings();
  let activeDraftId = null;
  let lastSyncSwitchCount = -1;
  let syncingDraftToStores = false;

  $: ignoredTrailingWhitespaceLine = confirmedTrailingWhitespaceLines.has(activeEditorLine)
    ? null
    : activeEditorLine;
  $: checkerIssues = [
    ...validateGuideStyle(guideDocument, validText, { ignoredTrailingWhitespaceLine, pvmeSpreadsheet: spreadsheetData, knownEmojiIds: emojiIds }),
    ...parserIssues(guideDocument)
  ];
  $: if (editor) {
    editor.dispatch({
      effects: setEditorIssuesEffect.of(checkerIssues)
    });
  }

  // -----------------------------
  // Wrappers for sync helpers
  // -----------------------------
  function _getMessageAtEditorLine(line) {
    return getMessageAtEditorLine(currentMessages, line);
  }

  function _scrollEditorToMessage(msgIndex, view) {
    scrollEditorToMessage(currentMessages, msgIndex, view);
  }

  function _highlightEditorMessage(msgIndex, view) {
    highlightEditorMessage(currentMessages, msgIndex, view);
  }

  // -----------------------------
  // Preview click handler
  // -----------------------------
  function handleMessageClick(e) {
    currentMessages = e.detail.messages;
    currentOffsets = e.detail.offsets;

    const msgIndex = e.detail.index;
    syncEngine.syncEditorToMessage(editor, msgIndex);
  }


  // ------------------------------------------------
  // Load guide from ?id=xxxx
  // ------------------------------------------------
  async function loadGuide(paramID) {
    pendingGuide = withExistingLocalDraft(await findGuideFromParam(paramID));
    showGuideModal = !!pendingGuide;
  }

  // -----------------------------
  // Modal button actions
  // -----------------------------
  async function confirmLoadGuide() {
    if (!pendingGuide) return;

    guideLoadStatus = "confirm";
    guideLoadError = "";
    try {
      const loaded = await captureGuideLoad(() => loadGuideText(pendingGuide, "auto"));

      if (loaded.hasExistingReview) {
        pendingGuide = {
          ...pendingGuide,
          ...loaded
        };
        return;
      }

      applyLoadedGuide(loaded, "");

      // Remove ?id from URL
      window.history.replaceState({}, document.title, "/guide-editor/");

      pendingGuide = null;
      showGuideModal = false;
    } catch (error) {
      guideLoadError = error.message || "The guide could not be opened. Please try again.";
    } finally {
      guideLoadStatus = "idle";
    }
  }

  async function openAnotherLocalGuideDraft() {
    if (!pendingGuide) return;

    pendingGuide = {
      ...pendingGuide,
      localDraft: null
    };

    await confirmLoadGuide();
  }

  function continueLocalGuideDraft() {
    const draftId = pendingGuide?.localDraft?.id;
    if (!draftId) return;

    drafts.switchTo(draftId);
    pendingGuide = null;
    showGuideModal = false;
    guideLoadStatus = "idle";
  }

  async function loadExistingReviewGuide() {
    if (!pendingGuide) return;
    guideLoadStatus = "review";
    guideLoadError = "";
    try {
      const loaded = await captureGuideLoad(() => loadGuideText(pendingGuide, "review"));
      applyLoadedGuide(loaded, "Loaded your submitted update.");
      pendingGuide = null;
      showGuideModal = false;
    } catch (error) {
      guideLoadError = error.message || "The submitted update could not be opened. Please try again.";
    } finally {
      guideLoadStatus = "idle";
    }
  }

  async function loadLiveGuideReplacingReview() {
    if (!pendingGuide) return;
    guideLoadStatus = "live";
    guideLoadError = "";
    try {
      const loaded = await captureGuideLoad(() => loadGuideText(pendingGuide, "master"));
      applyLoadedGuide(loaded, "Started a new draft from the PvME guide. Submitting will replace your existing submitted update.");
      pendingGuide = null;
      showGuideModal = false;
    } catch (error) {
      guideLoadError = error.message || "The live guide could not be opened. Please try again.";
    } finally {
      guideLoadStatus = "idle";
    }
  }

  function applyLoadedGuide(loaded, notice) {
    const guideText = loaded.originalText || "";
    const guide = {
      name: loaded.name || pendingGuide?.name,
      path: loaded.path || pendingGuide?.path,
      url: pendingGuide?.url,
      repo: loaded.repo || "pvme/pvme-guides",
      source: loaded.source || "master",
      branch: loaded.branch || "master",
      baseBranch: loaded.baseBranch || "master",
      prUrl: loaded.prUrl || "",
      existingReviewBranch: loaded.existingReviewBranch || "",
      existingReviewUrl: loaded.existingReviewUrl || "",
      reviewState: loaded.reviewState,
      expectedContributor: loaded.expectedContributor,
      dryRun: loaded.dryRun,
      originalText: guideText
    };

    const draftName = getNextLoadedGuideDraftName(guide);

    drafts.create({
      name: draftName,
      content: rewriteLegacyPresetUrls(guideText),
      loadedGuide: guide
    });

    guideNotice = loaded.notice || notice;
  }

  function cancelLoadGuide() {
    if (guideLoadStatus !== "idle") return;
    guideLoadError = "";
    pendingGuide = null;
    showGuideModal = false;
  }

  function withExistingLocalDraft(guide) {
    if (!guide?.path) return guide;

    const state = get(drafts);
    const localDraft = [...state.drafts]
      .filter(draft => draft.loadedGuide?.path === guide.path)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];

    return localDraft
      ? { ...guide, localDraft }
      : guide;
  }

  function getNextLoadedGuideDraftName(guide) {
    const baseName = guide.name || guide.path?.split("/").pop() || "Loaded guide";
    if (!guide.path) return baseName;

    const sameOriginDrafts = get(drafts).drafts
      .filter(draft => draft.loadedGuide?.path === guide.path);

    if (sameOriginDrafts.length === 0) {
      return baseName;
    }

    const escapedBaseName = baseName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const numberedName = new RegExp(`^${escapedBaseName} \\((\\d+)\\)$`);
    const usedNumbers = new Set();

    for (const draft of sameOriginDrafts) {
      const match = draft.name?.match(numberedName);
      if (match) {
        usedNumbers.add(Number(match[1]));
      } else if (draft.name === baseName) {
        usedNumbers.add(1);
      }
    }

    let nextNumber = 1;
    while (usedNumbers.has(nextNumber)) {
      nextNumber += 1;
    }

    return `${baseName} (${nextNumber})`;
  }

  function lineHasTrailingWhitespace(doc, lineNumber) {
    if (!doc || lineNumber < 1 || lineNumber > doc.lines) return false;
    return /[ \t]$/.test(doc.line(lineNumber).text);
  }

  function getTrailingWhitespaceLines(doc) {
    const lines = new Set();

    for (let lineNumber = 1; lineNumber <= doc.lines; lineNumber += 1) {
      if (lineHasTrailingWhitespace(doc, lineNumber)) {
        lines.add(lineNumber);
      }
    }

    return lines;
  }

  function confirmTrailingWhitespaceLine(doc, lineNumber) {
    const next = new Set(confirmedTrailingWhitespaceLines);

    if (lineHasTrailingWhitespace(doc, lineNumber)) {
      next.add(lineNumber);
    } else {
      next.delete(lineNumber);
    }

    confirmedTrailingWhitespaceLines = next;
  }

  function pruneConfirmedTrailingWhitespaceLines(doc) {
    const next = new Set(
      [...confirmedTrailingWhitespaceLines].filter(lineNumber =>
        lineHasTrailingWhitespace(doc, lineNumber)
      )
    );

    if (
      next.size !== confirmedTrailingWhitespaceLines.size
      || [...next].some(lineNumber => !confirmedTrailingWhitespaceLines.has(lineNumber))
    ) {
      confirmedTrailingWhitespaceLines = next;
    }
  }


  // ------------------------------------------------
  // Setup editor
  // ------------------------------------------------
  let initialDoc = "";
  let initialLoadedGuide = null;
  text.subscribe(v => (initialDoc = v))();
  loadedGuide.subscribe(v => (initialLoadedGuide = v))();

  const initialDraftState = get(drafts);
  const initialDraft = initialDraftState.drafts.find(draft => draft.id === initialDraftState.activeDraftId);
  const hasLegacyContent = initialDoc.trim().length > 0 || Boolean(initialLoadedGuide);
  const hasOnlyBlankInitialDraft = initialDraftState.drafts.length === 1
    && (initialDraft?.content || "").trim().length === 0
    && !initialDraft?.loadedGuide;

  if (hasLegacyContent && hasOnlyBlankInitialDraft) {
    drafts.updateActive({
      name: initialLoadedGuide?.name || initialLoadedGuide?.path?.split("/").pop() || "Current draft",
      content: initialDoc,
      loadedGuide: initialLoadedGuide
    });
  }

  initialDoc = rewriteLegacyPresetUrls(get(activeDraft)?.draft?.content ?? initialDoc);

  onMount(() => {
    removeEditorSettingsSubscription = editorSettings.subscribe(settings => {
      currentEditorSettings = normalizeEditorSettings(settings);
      showView = currentEditorSettings.showPreview;

      if (editor) {
        editor.dispatch({
          effects: reconfigureEditorSettings(currentEditorSettings)
        });
      }
    });

    function handleGlobalKeydown(e) {
      if (e.code !== "Space") return;
      if (!e.ctrlKey && !e.metaKey) return;

      e.preventDefault();
      showGuideSearch = true;
    }

    document.addEventListener("keydown", handleGlobalKeydown);
    removeGlobalKeydown = () => document.removeEventListener("keydown", handleGlobalKeydown);

    const state = EditorState.create({
      doc: exactDocument(initialDoc),
      extensions: [
        exactLineSeparator,
        reviewDiffCompartment.of([]),
        pvmeExtensions(text, {
          getMessageAtEditorLine: _getMessageAtEditorLine,
          scrollPreviewToMessage,
          highlightPreviewMessage,
          scrollEditorToMessage: _scrollEditorToMessage,
          highlightEditorMessage: _highlightEditorMessage
        }, currentEditorSettings),
        EditorView.updateListener.of((update) => {
          if (!update.selectionSet && !update.docChanged) return;

          const nextActiveLine = update.state.doc.lineAt(update.state.selection.main.head).number;

          if (nextActiveLine !== activeEditorLine) {
            confirmTrailingWhitespaceLine(update.state.doc, activeEditorLine);
          } else if (update.docChanged) {
            pruneConfirmedTrailingWhitespaceLines(update.state.doc);
          }

          activeEditorLine = nextActiveLine;
        })
      ]
    });

    editor = new EditorView({ state, parent: inputEl });
    syncEngine = editor.state.facet(SyncEngineFacet)[0];
    confirmedTrailingWhitespaceLines = getTrailingWhitespaceLines(editor.state.doc);

    removeActiveDraftSubscription = activeDraft.subscribe(({ draft, switchCount, isDeletionSwitch }) => {
      if (!draft || !editor) return;

      // Only sync if this is a new switch action or a different draft
      if (switchCount === lastSyncSwitchCount && draft.id === activeDraftId) return;

      lastSyncSwitchCount = switchCount;
      activeDraftId = draft.id;
      syncingDraftToStores = true;
      guideNotice = "";

      // If reviewing a PR and this switch was due to deletion, don't override the PR
      const currentLoadedGuide = get(loadedGuide);
      const isReviewingPr = currentLoadedGuide?.source === "review-pr";
      const skipLoadDueToReview = isReviewingPr && isDeletionSwitch;
      const draftText = rewriteLegacyPresetUrls(draft.content || "");

      if (!skipLoadDueToReview) {
        loadedGuide.set(draft.loadedGuide || null);
        text.set(draftText);
      }

      const cur = editor.state.doc.toString();
      const next = skipLoadDueToReview ? cur : draftText;
      if (cur !== next) {
        editor.dispatch({
          changes: { from: 0, to: cur.length, insert: exactDocument(next) }
        });
      }

      confirmedTrailingWhitespaceLines = getTrailingWhitespaceLines(editor.state.doc);
      syncingDraftToStores = false;
      if (!skipLoadDueToReview && draftText !== draft.content) {
        drafts.updateActive({ content: draftText });
      }
    });

    // --- Load guide from URL ---
    const params = new URLSearchParams(window.location.search);
    let handledGithubDevSession = false;
    if (params.get("githubSession")) {
      handledGithubDevSession = true;
      completeGithubDevLogin(params.get("githubSession"))
        .then(handleAuthenticatedUser)
        .catch(err => {
          submitAuthError = err?.message || "GitHub login could not be verified.";
          guideNotice = submitAuthError;
        });
      params.delete("githubSession");
      const nextUrl = `${window.location.pathname}${params.toString() ? `?${params}` : ""}${window.location.hash}`;
      window.history.replaceState({}, document.title, nextUrl);
    }

    if (params.get("authError")) {
      submitAuthError = params.get("authError");
      guideNotice = submitAuthError;
      params.delete("authError");
      params.delete("submit");
      const nextUrl = `${window.location.pathname}${params.toString() ? `?${params}` : ""}${window.location.hash}`;
      window.history.replaceState({}, document.title, nextUrl);
    }

    if (params.get("submit") === "1") {
      pendingSubmitAfterAuth = true;
      params.delete("submit");
      const nextUrl = `${window.location.pathname}${params.toString() ? `?${params}` : ""}${window.location.hash}`;
      window.history.replaceState({}, document.title, nextUrl);
    }

    if (params.has("id")) {
      loadGuide(params.get("id"));
    }

    if (!handledGithubDevSession) {
      getAuthenticatedUser()
        .then(handleAuthenticatedUser)
        .catch(() => {
          authUser.set(null);
          if (pendingSubmitAfterAuth) {
            pendingSubmitAfterAuth = false;
            requestLoginForSubmit();
          }
        });
    }

    editor.focus();

    // Sync store → editor
    removeTextSubscription = text.subscribe(v => {
      validText = v;

      const isReviewPr = get(loadedGuide)?.source === "review-pr";

      if (!syncingDraftToStores && activeDraftId && !isReviewPr) {
        drafts.updateActive({ content: v });
      }

      if (isReviewPr) {
        clearReviewPersistence();
      }

      const cur = editor.state.doc.toString();
      if (cur !== v) {
        editor.dispatch({
          changes: { from: 0, to: cur.length, insert: exactDocument(v) }
        });
        confirmedTrailingWhitespaceLines = getTrailingWhitespaceLines(editor.state.doc);
      }
    });

    removeLoadedGuideSubscription = loadedGuide.subscribe(v => {
      if (syncingDraftToStores || !activeDraftId) return;
      if (v?.source === "review-pr") {
        clearReviewPersistence();
        return;
      }
      drafts.updateActive({ loadedGuide: v });
    });
  });

  function handleAuthenticatedUser(user) {
    authUser.set(user);
    if (!pendingSubmitAfterAuth) return;

    pendingSubmitAfterAuth = false;
    if (isSignedIn(user)) {
      showSubmitPrModal = true;
    } else {
      requestLoginForSubmit();
    }
  }

  onDestroy(() => {
    removeGlobalKeydown?.();
    removeEditorSettingsSubscription?.();
    removeActiveDraftSubscription?.();
    removeTextSubscription?.();
    removeLoadedGuideSubscription?.();
    editor?.destroy();
  });

  // -----------------------------
  // Toolbar actions
  // -----------------------------
  function runCommand(name) {
    const commands = Object.assign({}, ...editor.state.facet(commandDispatch));
    const fn = commands[name];
    if (fn) fn(editor);
    editor.focus();
  }

  function insertAtCursor(text) {
    if (!editor) return;

    const view = editor;
    const sel = view.state.selection.main;

    const raw = text;
    const clean = raw.replace("|", "");

    const pipeIndex = raw.indexOf("|");
    const cursor =
      pipeIndex === -1 ? sel.from + clean.length : sel.from + pipeIndex;

    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: clean },
      selection: { anchor: cursor }
    });

    view.focus();
  }

  function getEditorCursorPosition() {
    return editor?.state.selection.main.head ?? null;
  }

  function replaceEditorText(nextText, cursorPosition = null) {
    if (!editor) return;

    const nextCursor = cursorPosition === null
      ? editor.state.selection.main.head
      : Math.min(Math.max(cursorPosition, 0), nextText.length);

    editor.dispatch({
      changes: {
        from: 0,
        to: editor.state.doc.length,
        insert: nextText
      },
      selection: { anchor: nextCursor },
      effects: EditorView.scrollIntoView(nextCursor, {
        y: "center",
        x: "nearest"
      })
    });

    text.set(nextText);
    editor.focus();
  }

  function handleGuideSearchSelect(guide) {
    guideLoadError = "";
    pendingGuide = withExistingLocalDraft(guide);
    showGuideSearch = false;
    showGuideModal = true;
  }

  function handleErrorJump(e) {
    if (!editor) return;

    const requestedLine = e.detail?.line || 1;
    const lineNumber = Math.min(
      Math.max(requestedLine, 1),
      editor.state.doc.lines
    );
    const line = editor.state.doc.line(lineNumber);

    editor.dispatch({
      selection: { anchor: Math.min(editor.state.doc.length, Math.max(0, e.detail?.range?.start.offset ?? line.from)) },
      effects: EditorView.scrollIntoView(line.from, {
        y: "center",
        x: "nearest"
      })
    });

    editor.focus();
  }

  function handleReviewCheckerIssues() {
    showSubmitPrModal = false;
    errorViewFlashKey += 1;
  }

  function isSignedIn(user) {
    return Boolean(user?.discordId || user?.githubId);
  }

  function requestLoginForSubmit() {
    loginSubmitAfter = true;
    loginRequestId += 1;
    showSubmitPrModal = false;
  }

  function handleOpenSubmitPr() {
    if (isSignedIn(get(authUser))) {
      showSubmitPrModal = true;
      return;
    }

    requestLoginForSubmit();
  }

  function clearReviewPersistence() {
    if (typeof window === "undefined") return;
    window.localStorage.removeItem("text");
    window.localStorage.removeItem("loadedGuide");
  }

  function handleReviewFileLoad(e) {
    const { pr, file, content } = e.detail;

    reviewSession.set({ pr, file });
    loadedGuide.set({
      path: file.path,
      name: file.path.split("/").pop(),
      repo: "pvme/pvme-guides",
      source: "review-pr",
      branch: pr.headBranch,
      baseBranch: "master",
      prUrl: pr.url,
      prNumber: pr.number,
      originalText: file.headContent || ""
    });
    text.set(content || "");
    clearReviewPersistence();
    guideNotice = `Reviewing PR #${pr.number}: ${file.path}`;
    tick().then(() => jumpReviewChange('first'));
  }

  function jumpReviewChange(direction) {
    if (!editor || !reviewChanges?.changePositions.length) return;
    const positions = reviewChanges.changePositions;
    const current = editor.state.selection.main.head;
    const target = direction === 'first' ? positions[0]
      : direction === 'previous' ? positions.findLast(position => position < current) ?? positions.at(-1)
        : positions.find(position => position > current) ?? positions[0];
    editor.dispatch({ selection: { anchor: target }, effects: EditorView.scrollIntoView(target, { y: 'center' }) });
    editor.focus();
  }

  function handleReviewMerged(e) {
    const pr = e.detail?.pr;
    const draft = get(activeDraft)?.draft;

    reviewSession.set(null);
    syncingDraftToStores = true;
    text.set(draft?.content || "");
    loadedGuide.set(draft?.loadedGuide || null);
    syncingDraftToStores = false;
    clearReviewPersistence();
    guideNotice = pr?.number
      ? `Merged PR #${pr.number}.`
      : "Pull request merged.";
  }

  function handleReviewClosed(e) {
    const pr = e.detail?.pr;
    const draft = get(activeDraft)?.draft;

    reviewSession.set(null);
    syncingDraftToStores = true;
    text.set(draft?.content || "");
    loadedGuide.set(draft?.loadedGuide || null);
    syncingDraftToStores = false;
    clearReviewPersistence();
    guideNotice = pr?.number
      ? `Closed PR #${pr.number}.`
      : "Pull request closed.";
  }

  function togglePreviewVisibility() {
    editorSettings.update(settings => {
      const current = normalizeEditorSettings(settings);

      return {
        ...current,
        showPreview: !current.showPreview
      };
    });
  }

  function openRenameDraftModal(draft) {
    draftToRename = draft;
    renameDraftValue = getDraftTitle(draft);
  }

  function requestNewDraft() {
    if (editor?.state.doc.toString().trim().length > 0) {
      showNewDraftConfirm = true;
      return;
    }

    createNewDraft();
  }

  function createNewDraft() {
    drafts.create();
    showNewDraftConfirm = false;
    guideNotice = "";
  }

  function confirmRenameDraft() {
    if (!draftToRename) return;
    drafts.rename(draftToRename.id, renameDraftValue);
    draftToRename = null;
    renameDraftValue = "";
  }

  function requestDeleteDraft({ draft, skipConfirmation }) {
    draftToDelete = draft;
    if (skipConfirmation) confirmDeleteDraft();
  }

  function confirmDeleteDraft() {
    if (!draftToDelete) return;
    drafts.delete(draftToDelete.id);
    draftToDelete = null;
  }

  function handleDraftModalKeydown(e) {
    const isButtonTarget = e.target instanceof Element && e.target.closest("button");

    if (showNewDraftConfirm) {
      if (e.key === "Escape") {
        e.preventDefault();
        showNewDraftConfirm = false;
      }

      if (e.key === "Enter" && !isButtonTarget) {
        e.preventDefault();
        createNewDraft();
      }
      return;
    }

    if (draftToRename) {
      if (e.key === "Escape") {
        e.preventDefault();
        draftToRename = null;
      }

      if (e.key === "Enter" && !isButtonTarget) {
        e.preventDefault();
        confirmRenameDraft();
      }
      return;
    }

    if (draftToDelete) {
      if (e.key === "Escape") {
        e.preventDefault();
        draftToDelete = null;
      }

      if (e.key === "Enter" && !isButtonTarget) {
        e.preventDefault();
        confirmDeleteDraft();
      }
    }
  }
</script>

<svelte:window on:keydown={handleDraftModalKeydown} />

<main>
  <div class="flex flex-col h-screen bg-slate-900">

    <Toolbar
      {insertAtCursor}
      {getEditorCursorPosition}
      {replaceEditorText}
      {showView}
      {loginRequestId}
      {loginSubmitAfter}
      on:command={(e) => runCommand(e.detail)}
      on:toggleView={togglePreviewVisibility}
      on:loadGuide={(e) => handleGuideSearchSelect(e.detail)}
      on:openGuideSearch={() => (showGuideSearch = true)}
      on:openSubmitPr={handleOpenSubmitPr}
      on:openReviewPr={() => (showReviewPrModal = true)}
      on:newDraft={requestNewDraft}
      on:renameDraft={(e) => openRenameDraftModal(e.detail)}
      on:deleteDraft={(e) => requestDeleteDraft(e.detail)}
    />


    <div class="flex-1 flex flex-row overflow-hidden">

      <!-- EDITOR -->
      <div
        class="w-1/2 ml-4 mr-2 mb-4 flex flex-col"
        class:w-full={!showView}
        class:mr-4={!showView}
      >
      {#if reviewChanges}
        <div class="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-t border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-300" aria-label="PR diff summary">
          <span class="font-semibold">PR changes · base → working text</span>
          <span class="text-emerald-300">+{reviewChanges.additions} added</span>
          <span class="text-rose-300">−{reviewChanges.deletions} removed</span>
          <span>Old / new line numbers · green is editable</span>
          {#if reviewChanges.changePositions.length}
            <div class="ml-auto flex gap-3">
              <button type="button" class="text-blue-200 hover:underline" on:click={() => jumpReviewChange('previous')}>Previous change</button>
              <button type="button" class="text-blue-200 hover:underline" on:click={() => jumpReviewChange('next')}>Next change</button>
            </div>
          {/if}
          {#if reviewChanges.approximate}<span>Large rewrite: showing changed sections in full.</span>{/if}
        </div>
      {/if}
      <div
        bind:this={inputEl}
        class="editor cm6-container flex-1 flex flex-col overflow-hidden"
      ></div>

        {#if guideNotice}
          <div class="mt-2 rounded border border-blue-800/50 bg-blue-950/30 px-3 py-2 text-sm text-blue-100">
            {guideNotice}
          </div>
        {/if}

        <ErrorView
          errors={checkerIssues}
          flashKey={errorViewFlashKey}
          on:jump={handleErrorJump}
        />
      </div>

      <!-- PREVIEW -->
      {#await constantsPromise}
        <p class="ml-2">Loading constants…</p>
      {:then}
        {#if showView}
          <div class="w-1/2 mr-4 ml-2 mb-4 overflow-auto discord-view">
            <DiscordView
              document={guideDocument}
              scrollBottom={scrollBottom}
              bind:messages={currentMessages}
              bind:offsets={currentOffsets}
              on:messageClick={handleMessageClick}
            />
          </div>
        {/if}
      {/await}
    </div>
  </div>

  <GuideLoadModal
    open={showGuideModal}
    guide={pendingGuide}
    loadingAction={guideLoadStatus}
    error={guideLoadError}
    on:confirm={confirmLoadGuide}
    on:continueLocalDraft={continueLocalGuideDraft}
    on:openAnotherDraft={openAnotherLocalGuideDraft}
    on:loadReview={loadExistingReviewGuide}
    on:loadLive={loadLiveGuideReplacingReview}
    on:cancel={cancelLoadGuide}
  />

  <GuideSearch
    open={showGuideSearch}
    on:select={(e) => handleGuideSearchSelect(e.detail)}
    on:cancel={() => (showGuideSearch = false)}
  />

  {#if submitPrModal}
    {#await submitPrModal then { default: SubmitPrModal }}
      <svelte:component this={SubmitPrModal}
        open={showSubmitPrModal}
        authError={submitAuthError}
        on:reviewIssues={handleReviewCheckerIssues}
        close={() => {
          showSubmitPrModal = false;
          submitAuthError = "";
        }}
      />
    {/await}
  {/if}

  {#if reviewPrModal}
    {#await reviewPrModal then { default: ReviewPrModal }}
      <svelte:component this={ReviewPrModal}
        open={showReviewPrModal}
        currentText={$text}
        on:loadFile={handleReviewFileLoad}
        on:merged={handleReviewMerged}
        on:closed={handleReviewClosed}
        close={() => {
          showReviewPrModal = false;
        }}
      />
    {/await}
  {/if}

  {#if showNewDraftConfirm}
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4">
      <div
        class="w-full max-w-md rounded border border-slate-700 bg-slate-800 p-5 text-white shadow-[0_16px_40px_rgba(0,0,0,0.5)]"
        role="dialog"
        aria-modal="true"
      >
        <h2 class="text-lg font-semibold">Create New Draft</h2>
        <p class="mt-3 text-sm text-slate-300">
          This draft is saved in My files. Creating a new draft will only clear the editor window.
        </p>
        <div class="mt-5 flex justify-end gap-2">
          <button
            class="rounded border border-slate-600 px-3 py-2 text-sm text-slate-100 hover:bg-slate-700"
            type="button"
            on:click={() => (showNewDraftConfirm = false)}
          >
            Cancel
          </button>
          <button class="toolbar-btn rounded font-medium" type="button" on:click={createNewDraft}>
            New draft
          </button>
        </div>
      </div>
    </div>
  {/if}

  {#if draftToRename}
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4">
      <div
        class="w-full max-w-md rounded border border-slate-700 bg-slate-800 p-5 text-white shadow-[0_16px_40px_rgba(0,0,0,0.5)]"
        role="dialog"
        aria-modal="true"
      >
        <form on:submit|preventDefault={confirmRenameDraft}>
          <h2 class="text-lg font-semibold">Rename Draft</h2>
          <label class="mt-4 block text-sm text-slate-300" for="draft-name">Draft name</label>
          <input
            id="draft-name"
            class="mt-2 w-full rounded border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-white outline-hidden focus:border-blue-400"
            bind:value={renameDraftValue}
          />
          <div class="mt-5 flex justify-end gap-2">
            <button
              class="rounded border border-slate-600 px-3 py-2 text-sm text-slate-100 hover:bg-slate-700"
              type="button"
              on:click={() => (draftToRename = null)}
            >
              Cancel
            </button>
            <button class="toolbar-btn rounded font-medium" type="submit">
              Rename
            </button>
          </div>
        </form>
      </div>
    </div>
  {/if}

  {#if draftToDelete}
    {@const isOnlyDraft = $drafts.drafts.length <= 1}
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4">
      <div
        class="w-full max-w-md rounded border border-slate-700 bg-slate-800 p-5 text-white shadow-[0_16px_40px_rgba(0,0,0,0.5)]"
        role="dialog"
        aria-modal="true"
      >
        <h2 class="text-lg font-semibold">Discard Draft</h2>
        <p class="mt-3 text-sm text-slate-300">
          {#if isOnlyDraft}
            Discard "{getDraftTitle(draftToDelete)}" and start a blank draft?
          {:else}
            Discard "{getDraftTitle(draftToDelete)}"?
          {/if}
        </p>
        <div class="mt-5 flex justify-end gap-2">
          <button
            class="rounded border border-slate-600 px-3 py-2 text-sm text-slate-100 hover:bg-slate-700"
            type="button"
            on:click={() => (draftToDelete = null)}
          >
            Cancel
          </button>
          <button
            class="rounded border border-red-700 bg-red-700 px-3 py-2 text-sm font-medium text-white hover:bg-red-800"
            type="button"
            on:click={confirmDeleteDraft}
          >
            Discard
          </button>
        </div>
      </div>
    </div>
  {/if}

</main>
