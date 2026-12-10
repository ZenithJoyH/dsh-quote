process.env.TZ = "Asia/Shanghai";
// Smoke test for dsh-quote's client bundle body (no browser needed).
const fs = require("fs");
const vm = require("vm");
const path = require("path");
const assert = require("assert");

const code = fs.readFileSync(path.join(__dirname, "..", "lib", "client.js"), "utf8");

function makeElement(tag) {
  return {
    tagName: tag.toUpperCase(),
    style: {},
    dataset: {},
    attributes: {},
    children: [],
    listeners: {},
    className: "",
    innerHTML: "",
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this.attributes[name]; },
    appendChild(child) { this.children.push(child); return child; },
    addEventListener(name, fn) { (this.listeners[name] ??= []).push(fn); },
    removeEventListener() {},
    querySelector() { return null; },
    closest() { return null; },
    contains() { return false; },
    focus() {},
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
    offsetWidth: 0,
    offsetHeight: 0
  };
}

const documentListeners = {};
const documentStub = {
  head: makeElement("head"),
  body: makeElement("body"),
  addEventListener(name, fn) { (documentListeners[name] ??= []).push(fn); },
  removeEventListener() {},
  createElement(tag) { return makeElement(tag); },
  querySelector() { return null; },
  createRange() {
    return { selectNodeContents() {}, collapse() {} };
  }
};

const reactStub = {
  createElement(type, props, ...children) { return { type, props, children }; },
  useRef(value) { return { current: value }; },
  useState(value) { return [value, () => {}]; },
  useEffect() {},
  useSyncExternalStore() { return []; }
};

let loaded = null;
const sandbox = {
  window: {
    __ModuleLoader__: {
      load(definition) {
        loaded = definition.factory((name) => {
          if (name === "react") return reactStub;
          throw new Error("unexpected require: " + name);
        });
      }
    },
    innerWidth: 1280,
    innerHeight: 800,
    getSelection() { return { isCollapsed: true, rangeCount: 0, removeAllRanges() {} }; }
  },
  document: documentStub,
  Element: class Element {},
  setTimeout,
  clearTimeout,
  console,
  Date,
  Math,
  Object,
  String,
  Number,
  Array,
  Map,
  Set,
  Symbol
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: "lib/client.js" });

assert.ok(loaded, "bundle should expose a module");
assert.strictEqual(typeof loaded.apply, "function");
const api = loaded.__test;
/** Drafts arrive as a string (Markdown fallback) or a semantic document. */
const draftText = (value) => (typeof value === "string" ? value : (value?.text ?? ""));

assert.ok(api, "test hooks should be exported");

// ---- pure helpers ----
assert.strictEqual(api.toBlockquote("a\n\nb"), "> a\n>\n> b");
assert.strictEqual(api.formatClock("2026-11-05T14:22:31+08:00"), "14:22");
assert.strictEqual(api.formatClock("nope"), "");

// ---- store ----
const S = "session-1";
assert.strictEqual(api.addQuote(S, { role: "assistant", messageId: "m1", text: "hello", time: "2026-11-05T14:22:00+08:00" }), true);
assert.strictEqual(api.addQuote(S, { role: "assistant", messageId: "m1", text: "hello" }), false, "duplicates are ignored");
assert.strictEqual(api.addQuote(S, { role: "selection", text: "fragment" }), true);
assert.strictEqual(api.quoteItems(S).length, 2);

const items = api.quoteItems(S);
const t = (key, params) => {
  const dict = {
    "compose.assistant": "引用 · 助手{time}",
    "compose.selection": "引用 · 选中文字"
  };
  let out = dict[key] ?? key;
  for (const [name, value] of Object.entries(params ?? {})) out = out.replace("{" + name + "}", String(value));
  return out;
};
api.setQuoteReply(S, items[0].id, "reply to hello");
const itemsWithReply = api.quoteItems(S);
const composed = api.composeDraft(itemsWithReply, "my reply", t);
assert.ok(composed.includes("> **引用 · 助手 · 14:22**"), composed);
assert.ok(composed.includes("> hello\n\nreply to hello"), composed);
assert.ok(composed.includes("> **引用 · 选中文字**"), composed);
assert.ok(composed.endsWith("\n\nmy reply"), composed);
api.setQuoteReply(S, items[0].id, "");

assert.strictEqual(api.composeDraft([], "only me", t), "only me");
assert.strictEqual(api.composeDraft([], "  ", t), "");

api.removeQuote(S, items[0].id);
assert.strictEqual(api.quoteItems(S).length, 1);
api.clearQuotes(S);
assert.strictEqual(api.quoteItems(S).length, 0);

for (let i = 0; i < 12; i += 1) api.addQuote(S, { role: "selection", text: "piece " + i });
assert.strictEqual(api.quoteItems(S).length, 8, "quote collection is capped");

// ---- submit path ----
api.clearQuotes(S);
api.addQuote(S, { role: "assistant", messageId: "m2", text: "quoted body", time: "2026-11-05T09:05:00+08:00" });
let submittedDraft = null;
let submitted = 0;
api.setActiveComposer({
  sessionId: S,
  t,
  phase: "plain",
  draftRef: { current: "my answer" },
  inputActions: {
    setDraft(text) { submittedDraft = text; },
    submit() { submitted += 1; }
  }
});
assert.strictEqual(api.submitWithQuotes(), true);
assert.ok(draftText(submittedDraft).includes("> quoted body"), draftText(submittedDraft));
assert.ok(draftText(submittedDraft).endsWith("\n\nmy answer"), draftText(submittedDraft));
assert.strictEqual(submitted, 1);
assert.strictEqual(api.quoteItems(S).length, 0, "quotes clear after submit");

// replies-only submit: no composer draft, but a per-quote reply exists
api.addQuote(S, { role: "assistant", messageId: "m3", text: "another quote", time: "2026-11-05T09:05:00+08:00" });
const solo = api.quoteItems(S)[0];
api.setQuoteReply(S, solo.id, "only card reply");
let soloDraft = null;
let soloSubmits = 0;
api.setActiveComposer({
  sessionId: S,
  t,
  phase: "plain",
  draftRef: { current: "" },
  inputActions: { setDraft(text) { soloDraft = text; }, submit() { soloSubmits += 1; } }
});
assert.strictEqual(api.submitWithQuotes(), true);
assert.ok(draftText(soloDraft).includes("> another quote\n\nonly card reply"), draftText(soloDraft));
assert.strictEqual(soloSubmits, 1);

// prefill: put quote+reply into the composer draft without submitting
api.addQuote(S, { role: "assistant", messageId: "m4", text: "draft quote", time: "2026-11-05T10:00:00+08:00" });
const draftItem = api.quoteItems(S)[0];
api.setQuoteReply(S, draftItem.id, "draft reply");
let prefilled = null;
let prefillSubmits = 0;
api.setActiveComposer({
  sessionId: S,
  t,
  phase: "plain",
  draftRef: { current: "" },
  inputActions: { setDraft(text) { prefilled = text; }, submit() { prefillSubmits += 1; } }
});
assert.strictEqual(api.prefillWithQuotes(), true);
assert.ok(draftText(prefilled).includes("> draft quote\n\ndraft reply"), draftText(prefilled));
assert.strictEqual(prefillSubmits, 0, "prefill must not send");
assert.strictEqual(api.quoteItems(S).length, 0, "cards clear after prefill");
api.setActiveComposer(null);

// ---- semantic prefill draft (native quote previews) ----
const fakeFormat = (text) => text.split("\n").map((line) => "> " + line).join("\n");
const snap = api.buildPrefillDraft([
  { text: "first", reply: "reply one" },
  { text: "second", reply: "" }
], "", fakeFormat);
assert.ok(snap, "semantic snapshot is built");
assert.strictEqual(snap.quotes.length, 2);
assert.strictEqual(snap.quotes[0].offset, 0);
assert.strictEqual(snap.quotes[0].length, fakeFormat("first").length);
assert.strictEqual(snap.text.slice(snap.quotes[0].offset, snap.quotes[0].offset + snap.quotes[0].length), fakeFormat("first"));
assert.ok(snap.text.includes("> first\n\nreply one"));
assert.ok(snap.text.includes("> second"));
assert.strictEqual(snap.references.length, 0);

// ---- plugin registration ----
const registered = [];
const effects = [];
const ctx = {
  effect(fn, label) { effects.push(label); const dispose = fn(); return dispose; },
  locale: { register(ns, dicts) { registered.push({ kind: "locale", ns, dicts }); return () => {}; } },
  slots: {
    inject(key, callback) { callback(); return () => {}; },
    register(entry, component) { registered.push({ kind: "slot", entry, component }); return () => {}; }
  }
};
loaded.apply(ctx);
assert.ok(registered.some((r) => r.kind === "locale" && r.ns === "dshQuote" && r.dicts.zh && r.dicts.en));
assert.ok(registered.some((r) => r.kind === "slot" && r.entry.name === "conversation.input.dock"));
assert.ok(registered.some((r) => r.kind === "slot" && r.entry.name === "conversation.chat.assistant-actions"));
const selectionEntry = registered.find((r) => r.kind === "slot" && r.entry.name === "conversation.chat.text-interaction");
assert.ok(selectionEntry, "selection action is registered");
assert.strictEqual(selectionEntry.entry.key, "quote", "it targets the built-in quote action");
assert.strictEqual(selectionEntry.entry.priority, -1, "lower priority shadows the built-in entry");
assert.ok(documentListeners.keydown.some((fn) => fn.length >= 1), "submit key handler is installed");
assert.ok(documentListeners.click.some((fn) => fn.length >= 1), "submit click handler is installed");
assert.ok(documentStub.head.children.length >= 1, "stylesheet is installed");

// ---- assistant action renders and collects the whole reply ----
const actionEntry = registered.find((r) => r.kind === "slot" && r.entry.name === "conversation.chat.assistant-actions");
const snapshot = {
  nodes: new Map([["node-1", {
    data: { finalNode: { messageId: "m9", blocks: [{ kind: "text", text: "whole reply" }], time: "2026-11-05T08:30:00+08:00" } }
  }]])
};
const tree = actionEntry.component({
  messageId: "m9",
  sessionId: "session-2",
  t,
  useChat: (selector) => selector(snapshot)
});
assert.ok(tree && tree.type === "button", "action renders a button");
tree.props.onClick();
assert.strictEqual(api.quoteItems("session-2").length, 1);
assert.strictEqual(api.quoteItems("session-2")[0].text, "whole reply");

// ---- selection action adds a card instead of inserting text ----
let dismissed = 0;
let cleared = 0;
const selectionButton = selectionEntry.component({
  dismiss: () => { dismissed += 1; },
  readText: () => "selected fragment",
  clearSelection: () => { cleared += 1; },
  sessionId: "session-3",
  t,
  useSession: (selector) => selector({ removed: false, subagent: null })
});
assert.ok(selectionButton && selectionButton.type === "button");
selectionButton.props.onClick();
assert.strictEqual(api.quoteItems("session-3").length, 1);
assert.strictEqual(api.quoteItems("session-3")[0].text, "selected fragment");
assert.strictEqual(dismissed, 1);
assert.strictEqual(cleared, 1);

// ---- side chat handoff ----
api.addQuote(S, { role: "assistant", messageId: "m5", text: "side chat quote", time: "2026-11-05T11:00:00+08:00" });
let sideChatArgs = null;
api.setPluginCtx({ get: (name) => name === "sideChat" ? { open(parentId, draft) { sideChatArgs = { parentId, draft }; return true; } } : undefined });
api.setActiveComposer({
  sessionId: S,
  t,
  phase: "plain",
  draftRef: { current: "main draft stays" },
  inputActions: { setDraft() {}, submit() {} }
});
assert.strictEqual(api.openInSideChat(), true);
assert.ok(sideChatArgs && sideChatArgs.parentId === S);
assert.ok(sideChatArgs.draft.includes("> side chat quote"));
assert.ok(!sideChatArgs.draft.includes("main draft stays"), "the main draft is not moved");
assert.strictEqual(api.quoteItems(S).length, 0, "cards clear after handoff");
api.setActiveComposer(null);
api.setPluginCtx(null);






// ---- semantic multi-quote draft ----
api.clearQuotes(S);
api.addQuote(S, { role: "selection", text: "first quote" });
api.addQuote(S, { role: "selection", text: "second quote" });
const multiItems = api.quoteItems(S);
api.setQuoteReply(S, multiItems[0].id, "reply one");

const doc = api.buildMultiQuoteDraft(api.quoteItems(S), "my question");
assert.strictEqual(doc.quotes.length, 2, "one quote span per card");
assert.strictEqual(doc.text.slice(doc.quotes[0].offset, doc.quotes[0].offset + doc.quotes[0].length), "> first quote");
assert.strictEqual(doc.text.slice(doc.quotes[1].offset, doc.quotes[1].offset + doc.quotes[1].length), "> second quote");
assert.ok(doc.text.includes("reply one"), doc.text);
assert.ok(doc.text.endsWith("my question"), doc.text);

/** A composer double whose state reflects the quote nodes actually created. */
function makeMachine(options = {}) {
	const machine = {
		drafts: [],
		quotes: [],
		texts: [],
		setDraftCalls: 0,
		setDraft(value) {
			machine.setDraftCalls += 1;
			machine.drafts.push(value);
			if (typeof value === "string") {
				if (options.acceptStrings !== false) machine.draft = value;
				return;
			}
			machine.draft = value?.text ?? "";
			// The host editor builds one node per span it accepts.
			if (options.acceptQuotes !== false) {
				machine.quotes = (value?.quotes ?? []).map((quote) => ({ text: quote.text }));
			}
		},
		insertQuote(text) {
			if (options.insertQuote === false) return false;
			machine.quotes.push({ text });
			machine.draft = (machine.draft ?? "") + "> " + text;
			return true;
		},
		insertText(text) {
			machine.texts.push(text);
			machine.draft = (machine.draft ?? "") + text;
			return true;
		},
		state: {
			getSnapshot: () => ({ phase: "plain", draft: machine.draft ?? "", draftRev: machine.setDraftCalls + machine.texts.length, quotes: machine.quotes })
		}
	};
	return machine;
}

function useMachine(machine) {
	api.setPluginCtx({ get: (name) => {
		if (name === "sessions") return { scope: () => ({ sessionId: S }) };
		if (name === "conversation") return { input: { for: () => machine } };
		return undefined;
	} });
}

// one semantic write carries both cards and the replies
const machine = makeMachine();
useMachine(machine);
api.setActiveComposer({
	sessionId: S,
	t,
	phase: "plain",
	draftRef: { current: "my question" },
	inputActions: { setDraft() {}, submit() {} }
});
assert.strictEqual(api.prefillWithQuotes(), true);
assert.strictEqual(machine.quotes.length, 2, "both cards became quote nodes");
assert.strictEqual(machine.quotes.map((quote) => quote.text).join("|"), "first quote|second quote");
assert.strictEqual(api.quoteItems(S).length, 0, "dock clears after acceptance");

// a composer that refuses the document falls back to one insertQuote per card
api.clearQuotes(S);
api.addQuote(S, { role: "selection", text: "alpha" });
api.addQuote(S, { role: "selection", text: "beta" });
const strict = makeMachine({ acceptQuotes: false, acceptStrings: false });
useMachine(strict);
api.setActiveComposer({
	sessionId: S,
	t,
	phase: "plain",
	draftRef: { current: "body" },
	inputActions: { setDraft() {}, submit() {} }
});
assert.strictEqual(api.prefillWithQuotes(), true);
assert.strictEqual(strict.quotes.map((quote) => quote.text).join("|"), "alpha|beta", "per-card fallback keeps every card");
assert.ok((strict.draft ?? "").includes("body"), "typed body is appended");

// a composer with no insertQuote falls back to the Markdown draft
api.clearQuotes(S);
api.addQuote(S, { role: "selection", text: "gamma" });
const deaf = makeMachine({ acceptQuotes: false, insertQuote: false });
useMachine(deaf);
let markdown = null;
api.setActiveComposer({
	sessionId: S,
	t,
	phase: "plain",
	draftRef: { current: "" },
	inputActions: { setDraft(value) { markdown = value; }, submit() {} }
});
assert.strictEqual(api.prefillWithQuotes(), true);
assert.ok(markdown !== null, "the dock falls back when no quote node can be created");

// submit uses the verified native path
api.clearQuotes(S);
api.addQuote(S, { role: "selection", text: "delta" });
const submitMachine = makeMachine();
useMachine(submitMachine);
let submittedNative = 0;
api.setActiveComposer({
	sessionId: S,
	t,
	phase: "plain",
	draftRef: { current: "send it" },
	inputActions: { setDraft() { throw new Error("markdown path should not run"); }, submit() { submittedNative += 1; } }
});
assert.strictEqual(api.submitWithQuotes(), true);
assert.strictEqual(submittedNative, 1);
assert.strictEqual(submitMachine.quotes.map((quote) => quote.text).join("|"), "delta");
assert.strictEqual(api.quoteItems(S).length, 0);

api.setPluginCtx(null);
console.log("ok — dsh-quote smoke test passed");

// ---- sent-message quote blocks render as previews again ----
assert.strictEqual(typeof api.quoteBlockRule.match, "function", "rule registered for tests");

// single block, mid-text
const sentText = "先看这条：\n\n> quoted body\n\n然后怎么办？";
const hit = api.quoteBlockRule.match(sentText, 0);
assert.ok(hit, "a quote block is matched");
assert.strictEqual(hit.id, "dsh-quote-block");
assert.strictEqual(sentText.slice(hit.start, hit.end), "> quoted body");
assert.strictEqual(api.unquoteBlock(sentText.slice(hit.start, hit.end)), "quoted body");

// multiple blocks separated by the reply text
const multiText = "> first block\n\nreply line\n\n> second block\n\nand a question";
let cursor = 0;
const found = [];
for (;;) {
	const m = api.quoteBlockRule.match(multiText, cursor);
	if (m === undefined) break;
	found.push(multiText.slice(m.start, m.end));
	cursor = m.end;
}
assert.deepStrictEqual(found, ["> first block", "> second block"]);

// non-quote text is left alone
assert.strictEqual(api.quoteBlockRule.match("普通问题，没有引用", 0), undefined);
// a ">" inside a sentence does not start a block
assert.strictEqual(api.quoteBlockRule.match("a > b 的比较", 0), undefined);


for (const metaKey of [true, false]) {
  const sessionId = "gesture";
  api.addQuote(sessionId, { role: "selection", text: "quoted text" });
  let prepared;
  api.setActiveComposer({ sessionId, t, phase: "plain", draftRef: { current: "reply" },
    inputActions: { setDraft(value) { prepared = value; }, submit() { throw new Error("native host owns submit"); } } });
  const target = new sandbox.Element();
  target.closest = () => ({ hasAttribute: () => false });
  documentListeners.keydown[0]({ key: "Enter", metaKey, target,
    preventDefault() { throw new Error("unexpected interception"); },
    stopPropagation() { throw new Error("gesture must reach host"); } });
  assert.match(draftText(prepared), /quoted text/);
}
