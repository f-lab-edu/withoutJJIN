import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {createDocumentListController, conversionLabel, hasPendingConversions}
    from "../../main/resources/static/js/workspace-documents.mjs";

import {uploadWorkspaceFile, completeWorkspaceUpload, validateUploadFile, UploadCompletionError}
    from "../../main/resources/static/js/workspace-upload.mjs";

import {canRemoveWorkspaceMember, removeWorkspaceMember} from "../../main/resources/static/js/workspace-members.mjs";

const html = readFileSync(new URL("../../main/resources/static/workspace.html", import.meta.url), "utf8");
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1]
    .replace(/^\s*import\s+\{[^}]+\}\s+from\s+"[^"]+";/gm, "");

class Element {
    constructor(tag = "div") {
        this.tagName = tag;
        this.children = [];
        this.listeners = {};
        this.attributes = {};
        this.dataset = {};
        this.files = [];
        this.value = "";
        this.hidden = false;
        this.textContent = "";
    }
    get value() { return this._value || ""; }
    set value(value) { this._value = value; if (value === "") this.files = []; }
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
    async fire(type) { for (const listener of this.listeners[type] || []) await listener({target: this, preventDefault() {}}); }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    setAttribute(name, value) { this.attributes[name] = value; }
    removeAttribute(name) { delete this.attributes[name]; delete this[name]; }
    reset() { this.value = ""; }
    focus() {}
    scrollIntoView() {}
}

async function flush() { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); }

async function page(options = {}) {
    const nodes = new Map();
    for (const match of html.matchAll(/<([a-z0-9-]+)\b([^>]*\bid="([^"]+)"[^>]*)>/gi)) {
        const node = new Element(match[1]);
        node.hidden = /\bhidden\b/.test(match[2]);
        nodes.set(match[3], node);
    }
    const events = {}, calls = [], timers = new Map();
    let timerId = 0;
    const confirmations = [];
    const storage = options.storage || new Map();
    const model = {userId: options.userId ?? 7, completionStatus: options.completionStatus ?? 200,
        targetDocumentId: options.resumeDocumentId ?? 10, fileName: "이력서.docx", documents: options.documents || [
        {id: 10, title: "<img src=x onerror=alert(1)>", revision: 1, versionCount: 1, createdAt: "2026-11-08T10:00:00", conversionStatus: "COMPLETED"},
        {id: 11, title: "변환 중인 문서", revision: 1, versionCount: 1, createdAt: "2026-11-08T10:00:00", conversionStatus: "PROCESSING"},
        {id: 12, title: "실패한 문서", revision: 1, versionCount: 1, createdAt: "2026-11-08T10:00:00", conversionStatus: "FAILED"}
    ]};
    model.members = options.members || [
        {userId:7, displayName:"생성자", joinedAt:"2026-11-25T12:00:00"},
        {userId:8, displayName:"<img src=x onerror=alert(1)>", joinedAt:"2026-11-25T12:00:00"},
        {userId:9, displayName:"다른 멤버", joinedAt:"2026-11-25T12:00:00"}
    ];
    model.confirmRemoval = true; model.removalStatus = 204; model.createdBy = 7;
    const json = (value, status = 200) => ({ok: status < 400, status, json: async () => value});
    async function fetchImpl(path, init) {
        calls.push({path, init});
        if (path === "/api/v1/auth/me") return json({id: model.userId, email: "test@example.com", csrfToken: "csrf"});
        if (path === "/api/v1/workspaces/3") return json({id: 3, name: "테스트팀", createdBy: model.createdBy,
            createdAt: "2026-11-08T10:00:00", members: model.members.map(member => ({...member}))});
        if (path === "/api/v1/workspaces") return json([{id: 3, name: "테스트팀"}]);
        if (path === "/api/v1/workspaces/3/documents") return json(model.documents);
        if (path === "/api/v1/auth/logout") return json(null);
        if (/^\/api\/v1\/workspaces\/3\/members\/\d+$/.test(path) && init.method === "DELETE") {
            if (model.removalGate) await model.removalGate;
            if (model.removalFailure) throw model.removalFailure;
            if (model.removalStatus === 204) model.members = model.members.filter(member => member.userId !== Number(path.split("/").at(-1)));
            return json(null, model.removalStatus);
        }
        if (path === "/api/v1/workspaces/3/uploads" || /^\/api\/v1\/workspaces\/3\/documents\/\d+\/uploads$/.test(path)) {
            if (model.issuanceGate) await model.issuanceGate;
            model.targetDocumentId = path === "/api/v1/workspaces/3/uploads" ? null : Number(path.split("/")[6]);
            model.fileName = JSON.parse(init.body).fileName;
            return json({uploadId: 501, uploadUrl: "https://upload.example.invalid/word", storageKey: "workspaces/3/uploads/word"});
        }
        if (path === "https://upload.example.invalid/word") return json(null);
        if (path === "/api/v1/uploads/501/complete") {
            if (model.completionStatus !== 200) return json(null, model.completionStatus);
            const documentId = model.targetDocumentId ?? 601;
            const existing = model.documents.find(value => value.id === documentId);
            if (existing) { existing.revision++; existing.versionCount = (existing.versionCount ?? 0) + 1; existing.conversionStatus = "PENDING"; }
            else model.documents.push({id: documentId, title: model.fileName, revision: 1, versionCount: 1,
                createdAt: "2030-01-01T00:00:00", conversionStatus: "PENDING"});
            return json({uploadId: 501, documentId, documentVersionId: 701});
        }
        throw new Error("Unexpected request " + path);
    }
    const assignments = [];
    const context = {
        document: {getElementById: id => { assert.ok(nodes.has(id), "Missing HTML element: " + id); return nodes.get(id); },
            createElement: tag => new Element(tag)},
        window: {addEventListener: (name, listener) => { events[name] = listener; },
            confirm: message => {confirmations.push(message); return model.confirmRemoval;}},
        location: {pathname: "/workspaces/3", search: options.search || "", assign: value => assignments.push(value), reload() {}},
        sessionStorage: {getItem: key => storage.get(key) ?? null,
            setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key)},
        Option: class extends Element { constructor(text, value) { super("option"); this.textContent = text; this.value = value; } },
        AbortController, URLSearchParams, fetch: fetchImpl, console,
        uploadWorkspaceFile: args => uploadWorkspaceFile({...args, fetchImpl}),
        completeWorkspaceUpload: args => completeWorkspaceUpload({...args, fetchImpl}),
        validateUploadFile, UploadCompletionError,
        canRemoveWorkspaceMember, removeWorkspaceMember: args => removeWorkspaceMember({...args,fetchImpl}),
        conversionLabel, hasPendingConversions,
        createDocumentListController: args => createDocumentListController({...args, fetchImpl,
            setTimer: callback => { timers.set(++timerId, callback); return timerId; }, clearTimer: id => timers.delete(id)}),
    };
    vm.runInNewContext(script, context, {filename: "workspace-inline.mjs"});
    await flush();
    return {nodes, calls, events, timers, model, assignments, json, storage, confirmations};
}

test("renders document titles as text, labels statuses and only offers PDF for completed documents", async () => {
    const p = await page();
    const rows = p.nodes.get("documents-list").children;
    assert.equal(rows.length, 3);
    assert.equal(rows[0].children[0].children[0].textContent, p.model.documents[0].title);
    assert.equal(rows[0].children[1].textContent, "변환 완료");
    assert.equal(rows[0].children[2].textContent, "PDF 보기");
    assert.equal(rows[1].children.length, 3);
    assert.equal(rows[1].children[1].textContent, "변환 중");
    assert.equal(rows[2].children[1].textContent, "변환 실패");
    assert.equal(p.timers.size, 1);
    p.events.pagehide();
});

test("completed document links open the dedicated review page", async () => {
    const p = await page();
    const link = p.nodes.get("documents-list").children[0].children[2];
    assert.equal(link.tagName, "a");
    assert.equal(link.href, "/workspaces/3/documents/10/review");
    assert.equal(link.listeners.click, undefined);
    p.events.pagehide();
});

test("leaving the workspace stops document polling", async () => {
    const p = await page();
    p.events.pagehide();
    assert.equal(p.timers.size, 0);
});

function row(p, index = 0) { return p.nodes.get("documents-list").children[index]; }
function versionButton(p, index = 0) { return row(p, index).children.at(-1); }
async function chooseFile(p, name = "수정 이력서.docx") {
    p.nodes.get("upload-file").files = [{name, size: 1024}];
    await p.nodes.get("upload-file").fire("change");
}

test("selects the document explicitly and cancellation restores new document upload", async () => {
    const p = await page();
    await versionButton(p).fire("click");
    assert.equal(p.nodes.get("upload-target").hidden, false);
    assert.equal(p.nodes.get("upload-target").textContent, "새 버전 대상: " + p.model.documents[0].title);
    assert.equal(p.nodes.get("upload-submit").textContent, "새 버전 업로드");
    await chooseFile(p);
    await p.nodes.get("upload-target-clear").fire("click");
    assert.equal(p.nodes.get("upload-target").hidden, true);
    assert.equal(p.nodes.get("upload-submit").textContent, "파일 업로드");
    assert.equal(p.nodes.get("upload-file").files.length, 0);
    assert.equal(p.calls.filter(call => call.init.method === "POST").length, 0);
    p.events.pagehide();
});

test("uploads to the selected Document and refreshes the same row to V2 with conversion polling", async () => {
    const p = await page();
    await versionButton(p).fire("click");
    await chooseFile(p);
    await p.nodes.get("upload-form").fire("submit");
    await flush();
    assert.equal(p.calls.filter(call => call.path === "/api/v1/workspaces/3/documents/10/uploads").length, 1);
    assert.equal(p.calls.filter(call => call.init.method === "PUT").length, 1);
    assert.equal(p.model.documents.length, 3);
    assert.equal(p.model.documents[0].revision, 2);
    assert.match(row(p).children[0].children[1].textContent, /버전 2/);
    assert.equal(row(p).children[1].textContent, "변환 대기");
    assert.equal(p.nodes.get("upload-document-id").textContent, "10");
    assert.equal(p.nodes.get("upload-result-message").textContent, "새 버전 등록이 완료됐어요.");
    assert.equal(p.nodes.get("upload-target").hidden, true);
    assert.ok(p.timers.size > 0);
    p.events.pagehide();
});

test("new document mode does not guess an existing Document from the file name", async () => {
    const p = await page({documents: [{id: 10, title: "이력서.docx", revision: 1,
        createdAt: "2030-01-01T00:00:00", conversionStatus: "COMPLETED"}]});
    await chooseFile(p, "이력서.docx");
    await p.nodes.get("upload-form").fire("submit");
    await flush();
    assert.equal(p.calls.filter(call => call.path === "/api/v1/workspaces/3/uploads").length, 1);
    assert.equal(p.model.documents[0].revision, 1);
    assert.equal(p.model.documents.length, 2);
    assert.equal(p.nodes.get("upload-document-id").textContent, "601");
    p.events.pagehide();
});

test("busy upload prevents switching documents or returning to new document mode", async () => {
    const p = await page();
    let release;
    p.model.issuanceGate = new Promise(resolve => { release = resolve; });
    await versionButton(p).fire("click");
    await chooseFile(p);
    const uploading = p.nodes.get("upload-form").fire("submit");
    await flush();
    assert.equal(versionButton(p, 1).disabled, true);
    assert.equal(p.nodes.get("upload-target-clear").disabled, true);
    await versionButton(p, 1).fire("click");
    await p.nodes.get("upload-target-clear").fire("click");
    assert.equal(p.nodes.get("upload-target").textContent, "새 버전 대상: " + p.model.documents[0].title);
    release();
    await uploading;
    assert.equal(p.calls.filter(call => call.path === "/api/v1/workspaces/3/documents/10/uploads").length, 1);
    p.events.pagehide();
});

test("completion failure survives page reload and retries the same DocumentUpload without a new PUT", async () => {
    const p = await page({completionStatus: 502});
    await versionButton(p).fire("click");
    await chooseFile(p);
    await p.nodes.get("upload-form").fire("submit");
    assert.equal(p.nodes.get("upload-retry").hidden, false);
    assert.equal(p.nodes.get("upload-file").disabled, true);
    assert.equal(versionButton(p, 1).disabled, true);
    const pending = JSON.parse(p.storage.get("ftfm.pending-upload.3.7"));
    assert.equal(pending.documentId, 10);
    assert.equal(pending.uploadId, 501);
    assert.equal(pending.documentTitle, p.model.documents[0].title);
    assert.equal(Object.hasOwn(pending, "uploadUrl"), false);
    assert.equal(Object.hasOwn(pending, "csrfToken"), false);
    p.events.pagehide();

    const restored = await page({storage: p.storage});
    assert.equal(restored.nodes.get("upload-target").hidden, false);
    assert.equal(restored.nodes.get("upload-retry").hidden, false);
    await restored.nodes.get("upload-retry").fire("click");
    await flush();
    assert.equal(restored.calls.filter(call => call.path === "/api/v1/uploads/501/complete").length, 1);
    assert.equal(restored.calls.filter(call => call.init.method === "PUT").length, 0);
    assert.equal(restored.calls.filter(call => call.path.endsWith("/uploads")).length, 0);
    assert.equal(restored.nodes.get("upload-document-id").textContent, "10");
    assert.equal(restored.storage.size, 0);
    assert.equal(restored.model.documents[0].revision, 2);
    restored.events.pagehide();
});

test("invalid stored document IDs and another user's pending upload are not restored", async () => {
    for (const documentId of [0, -1, "10"]) {
        const storage = new Map([["ftfm.pending-upload.3.7", JSON.stringify({workspaceId: 3,
            uploadId: 501, expectedUserId: 7, fileName: "이력서.docx", documentId})]]);
        const p = await page({storage});
        assert.equal(p.nodes.get("upload-retry").hidden, true);
        assert.equal(p.nodes.get("upload-target").hidden, true);
        p.events.pagehide();
    }
    const storage = new Map([["ftfm.pending-upload.3.7", JSON.stringify({workspaceId: 3,
        uploadId: 501, expectedUserId: 8, fileName: "이력서.docx", documentId: 10})]]);
    const p = await page({storage});
    assert.equal(p.nodes.get("upload-retry").hidden, true);
    p.events.pagehide();
});

test("document cards show the latest number separately from the actual version count", async () => {
    const p = await page({documents: [{id: 10, title: "버전 번호가 띄엄띄엄인 문서", revision: 5, versionCount: 2,
        createdAt: "2030-01-01T00:00:00", conversionStatus: "COMPLETED"}]});
    assert.equal(row(p).className, "document-row");
    assert.equal(row(p).children[0].children[1].textContent, "최신 V5 · 버전 2개");
    assert.match(row(p).children[0].children[2].textContent, /^문서 생성/);
    p.events.pagehide();
});

test("a document without versions is shown without a PDF link", async () => {
    const p = await page({documents: [{id: 10, title: "빈 문서", revision: 0, versionCount: 0,
        createdAt: "2030-01-01T00:00:00", conversionStatus: null}]});
    assert.equal(row(p).children[0].children[1].textContent, "등록된 버전 없음");
    assert.equal(row(p).children[1].textContent, "버전 없음");
    assert.equal(row(p).children.some(child => child.tagName === "a"), false);
    p.events.pagehide();
});

test("a missing version count is not guessed from the revision number", async () => {
    const p = await page({documents: [{id: 10, title: "개수 없는 응답", revision: 5,
        createdAt: "2030-01-01T00:00:00", conversionStatus: "COMPLETED"}]});
    assert.equal(row(p).children[0].children[1].textContent, "최신 V5 · 버전 개수 확인 필요");
    p.events.pagehide();
});

test("new file button clears the selected version target and does not send an upload", async () => {
    const p = await page();
    await versionButton(p).fire("click");
    await chooseFile(p);
    await p.nodes.get("documents-add").fire("click");
    assert.equal(p.nodes.get("upload-target").hidden, true);
    assert.equal(p.nodes.get("upload-file").files.length, 0);
    assert.equal(p.nodes.get("upload-submit").textContent, "파일 업로드");
    assert.equal(p.calls.some(call => call.init.method === "POST"), false);
    p.events.pagehide();
});

test("document cards link to their own history page", async () => {
    const p = await page();
    assert.equal(row(p).children[0].children[3].href, "/workspaces/3/documents/10/history");
    p.events.pagehide();
});

test("history upload link selects the requested Document after authorization", async () => {
    const p = await page({search: "?uploadDocumentId=11"});
    assert.equal(p.nodes.get("upload-target").textContent, "새 버전 대상: 변환 중인 문서");
    await chooseFile(p); await p.nodes.get("upload-form").fire("submit"); await flush();
    assert.equal(p.calls.some(call => call.path === "/api/v1/workspaces/3/documents/11/uploads"), true);
    p.events.pagehide();
});

test("unknown or malformed history upload target cannot silently create a new Document", async () => {
    for (const search of ["?uploadDocumentId=999", "?uploadDocumentId=0", "?uploadDocumentId=10&uploadDocumentId=11", "?uploadDocumentId=9007199254740992"]) {
        const p = await page({search});
        assert.equal(p.nodes.get("upload-file").disabled, true);
        assert.equal(p.nodes.get("upload-submit").disabled, true);
        assert.match(p.nodes.get("upload-status").textContent, /찾을 수 없어요/);
        await p.nodes.get("documents-add").fire("click");
        assert.equal(p.nodes.get("upload-file").disabled, false);
        p.events.pagehide();
    }
});

test("an existing completion retry takes priority over a history upload target", async () => {
    const p = await page({completionStatus: 502});
    await versionButton(p).fire("click"); await chooseFile(p); await p.nodes.get("upload-form").fire("submit"); await flush();
    const restored = await page({storage: p.storage, search: "?uploadDocumentId=11"});
    assert.equal(restored.nodes.get("upload-target").textContent, "새 버전 대상: " + restored.model.documents[0].title);
    assert.equal(restored.nodes.get("upload-retry").hidden, false);
    assert.equal(restored.nodes.get("upload-file").disabled, true);
    p.events.pagehide(); restored.events.pagehide();
});


function removalButtons(p) { return p.nodes.get("members").children.flatMap(row => row.children[2]?.children || []); }
function removalButton(p, index = 0) { return removalButtons(p)[index]; }
function deleteCalls(p) { return p.calls.filter(call => call.init?.method === "DELETE"); }

test("creator sees kick buttons for other members but never for self", async () => {
    const p = await page();
    assert.equal(p.nodes.get("member-actions-heading").hidden, false);
    assert.equal(removalButtons(p).length, 2);
    assert.equal(p.nodes.get("members").children[0].children[2].children.length, 0);
    assert.match(removalButton(p).attributes["aria-label"], /<img src=x onerror=alert\(1\)>/);
    p.events.pagehide();
});

test("normal member sees no kick action or management column", async () => {
    const p = await page({userId:8});
    assert.equal(p.nodes.get("member-actions-heading").hidden, true);
    assert.equal(removalButtons(p).length, 0); p.events.pagehide();
});

test("canceling named confirmation never sends DELETE and preserves list", async () => {
    const p = await page(); p.model.confirmRemoval = false;
    await removalButton(p).fire("click");
    assert.equal(p.confirmations.length, 1); assert.match(p.confirmations[0], /<img src=x onerror=alert\(1\)>/);
    assert.match(p.confirmations[0], /공유 초대 URL로 재가입/);
    assert.equal(deleteCalls(p).length, 0); assert.equal(p.nodes.get("members").children.length, 3);
    assert.equal(removalButton(p).disabled, false); p.events.pagehide();
});

test("successful kick updates only member rows and all counts while preserving document screen", async () => {
    const p = await page(); const documentRows = p.nodes.get("documents-list").children;
    await removalButton(p).fire("click");
    assert.equal(deleteCalls(p).length, 1); assert.equal(deleteCalls(p)[0].path, "/api/v1/workspaces/3/members/8");
    assert.equal(deleteCalls(p)[0].init.headers["X-CSRF-TOKEN"], "csrf");
    assert.equal(p.nodes.get("members").children.length, 2);
    assert.equal(p.nodes.get("member-count").textContent, "2명");
    assert.equal(p.nodes.get("members-summary").textContent, "2명");
    assert.equal(p.nodes.get("nav-member-count").textContent, "2");
    assert.equal(p.nodes.get("documents-list").children, documentRows);
    assert.equal(p.nodes.get("member-status").dataset.error, "false"); p.events.pagehide();
});

test("failed kick preserves list and counts and shows safe error text", async () => {
    for (const status of [403,404,500]) {
        const p = await page(); p.model.removalStatus = status;
        await removalButton(p).fire("click");
        assert.equal(p.nodes.get("members").children.length, 3);
        assert.equal(p.nodes.get("member-count").textContent, "3명");
        assert.equal(p.nodes.get("member-status").dataset.error, "true");
        assert.equal(removalButton(p).disabled, false); p.events.pagehide();
    }
});

test("pending kick disables actions and ignores repeated clicks", async () => {
    const p = await page(); let release;
    p.model.removalGate = new Promise(resolve => {release = resolve;});
    const button = removalButton(p); const pending = button.fire("click"); await flush();
    assert.equal(button.disabled, true); assert.equal(p.nodes.get("logout").disabled, true);
    assert.equal(p.nodes.get("workspace-select").disabled, true);
    await button.fire("click"); assert.equal(deleteCalls(p).length, 1); assert.equal(p.confirmations.length, 1);
    release(); await pending; assert.equal(p.nodes.get("workspace-select").disabled, false); p.events.pagehide();
});

test("changed login account stops kick and preserves existing list", async () => {
    const p = await page(); p.model.userId = 8;
    await removalButton(p).fire("click");
    assert.equal(deleteCalls(p).length, 0); assert.equal(p.nodes.get("members").children.length, 3);
    assert.match(p.nodes.get("member-status").textContent, /계정이 바뀌었어요/); p.events.pagehide();
});

test("late successful response does not update a page that was left", async () => {
    const p = await page(); let release;
    p.model.removalGate = new Promise(resolve => {release = resolve;});
    const pending = removalButton(p).fire("click"); await flush(); p.events.pagehide();
    release(); await pending;
    assert.equal(p.nodes.get("members").children.length, 3); assert.equal(p.nodes.get("member-status").hidden, true);
});
