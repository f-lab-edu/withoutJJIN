import test from "node:test";
import assert from "node:assert/strict";
import {canRemoveWorkspaceMember, removeWorkspaceMember} from "../../main/resources/static/js/workspace-members.mjs";

function fixture(options = {}) {
    const calls = []; let meCount = 0;
    const detail = options.detail ?? {id:3, createdBy:7, members:[{userId:7}, {userId:8}]};
    const fetchImpl = async (path, init) => {
        calls.push({path, init});
        if (options.readFailure && init.method !== "DELETE") throw new Error("private response content");
        if (path === "/api/v1/auth/me") {
            meCount++;
            return {ok:true, status:200, json:async () => ({id:options.changeAccount && meCount > 1 ? 9 : 7,
                csrfToken:options.csrf ?? "fresh-csrf"})};
        }
        if (path === "/api/v1/workspaces/3") return {ok:true, status:200, json:async () => detail};
        if (options.deleteFailure) throw new Error("sensitive internal detail");
        const status = options.status ?? 204;
        return {ok:status < 400, status, json:async () => {throw new Error("must not read 204 or remote error body");}};
    };
    return {calls, run:args => removeWorkspaceMember({workspaceId:3,userId:8,expectedUserId:7,fetchImpl,...args})};
}

test("only the workspace creator can remove another current member", () => {
    const detail = {id:3, createdBy:7, members:[{userId:7}, {userId:8}, {userId:9}]};
    assert.equal(canRemoveWorkspaceMember(detail, 7, 8), true);
    assert.equal(canRemoveWorkspaceMember(detail, 7, 7), false);
    assert.equal(canRemoveWorkspaceMember(detail, 8, 9), false);
    assert.equal(canRemoveWorkspaceMember(detail, 7, 99), false);
    assert.equal(canRemoveWorkspaceMember({...detail,members:[{userId:8}]}, 7, 8), false);
});

test("DELETE uses current session CSRF and completes 204 without parsing JSON", async () => {
    const f = fixture(); await f.run();
    assert.deepEqual(f.calls.map(call => call.path), ["/api/v1/auth/me","/api/v1/workspaces/3","/api/v1/auth/me","/api/v1/workspaces/3/members/8"]);
    assert.ok(f.calls.every(call => call.init.credentials === "same-origin" && call.init.cache === "no-store" && call.init.redirect === "error"));
    assert.equal(f.calls.at(-1).init.headers["X-CSRF-TOKEN"], "fresh-csrf");
});

test("invalid IDs and self-removal never send requests", async () => {
    for (const args of [{workspaceId:0}, {userId:-1}, {expectedUserId:0}, {userId:7}]) {
        const f = fixture(); await assert.rejects(f.run(args)); assert.equal(f.calls.length, 0);
    }
});

test("changed creator, removed target or wrong workspace stops DELETE", async () => {
    for (const detail of [{id:3,createdBy:9,members:[{userId:7},{userId:8}]},
        {id:3,createdBy:7,members:[{userId:7}]}, {id:4,createdBy:7,members:[{userId:7},{userId:8}]}]) {
        const f = fixture({detail}); await assert.rejects(f.run(), error => error.status === 403);
        assert.equal(f.calls.some(call => call.init.method === "DELETE"), false);
    }
});

test("account change during preflight stops DELETE", async () => {
    const f = fixture({changeAccount:true}); await assert.rejects(f.run(), error => error.status === 401);
    assert.equal(f.calls.some(call => call.init.method === "DELETE"), false);
});

test("invalid CSRF token stops DELETE", async () => {
    for (const csrf of ["", " ", "bad\r\nheader"]) {
        const f = fixture({csrf}); await assert.rejects(f.run(), error => error.status === 403);
        assert.equal(f.calls.some(call => call.init.method === "DELETE"), false);
    }
});

for (const status of [400,401,403,404,500]) {
    test("HTTP " + status + " is reported without reading remote response content", async () => {
        const f = fixture({status}); await assert.rejects(f.run(), error => error.status === status && !error.message.includes("must not read"));
        assert.equal(f.calls.filter(call => call.init.method === "DELETE").length, 1);
    });
}

test("preflight network failure never sends DELETE or exposes exception detail", async () => {
    const f = fixture({readFailure:true});
    await assert.rejects(f.run(), error => !error.message.includes("private response"));
    assert.equal(f.calls.some(call => call.init.method === "DELETE"), false);
});

test("unknown DELETE outcome asks for refresh and does not automatically retry", async () => {
    const f = fixture({deleteFailure:true});
    await assert.rejects(f.run(), error => error.message.includes("새로고침") && !error.message.includes("sensitive"));
    assert.equal(f.calls.filter(call => call.init.method === "DELETE").length, 1);
});

test("aborted operation never starts preflight", async () => {
    const signal = AbortSignal.abort(); const f = fixture();
    await assert.rejects(f.run({signal}), {name:"AbortError"}); assert.equal(f.calls.length, 0);
});
