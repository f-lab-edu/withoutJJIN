const validId = value => Number.isSafeInteger(value) && value > 0;

export function canRemoveWorkspaceMember(detail, currentUserId, targetUserId) {
    return [detail?.id, currentUserId, targetUserId].every(validId)
        && detail.createdBy === currentUserId && targetUserId !== currentUserId
        && Array.isArray(detail.members)
        && detail.members.some(member => member.userId === currentUserId)
        && detail.members.some(member => member.userId === targetUserId);
}

export class WorkspaceMemberRemovalError extends Error {
    constructor(message, status) { super(message); this.name = "WorkspaceMemberRemovalError"; this.status = status; }
}

export async function removeWorkspaceMember({workspaceId, userId, expectedUserId, fetchImpl = fetch, signal}) {
    if (![workspaceId, userId, expectedUserId].every(validId) || userId === expectedUserId) {
        throw new WorkspaceMemberRemovalError("강퇴할 멤버와 워크스페이스를 확인해 주세요.", 400);
    }
    async function read(path) {
        signal?.throwIfAborted();
        let response;
        try { response = await fetchImpl(path, {credentials: "same-origin", cache: "no-store", redirect: "error", signal}); }
        catch (_) {
            signal?.throwIfAborted();
            throw new WorkspaceMemberRemovalError("로그인·멤버 정보를 확인하지 못해 강퇴 요청을 보내지 않았어요.");
        }
        signal?.throwIfAborted();
        if (!response.ok) throw new WorkspaceMemberRemovalError(response.status === 401
            ? "로그인이 만료됐어요. 화면을 새로고침한 뒤 다시 로그인해 주세요."
            : "멤버 관리 권한을 확인하지 못했어요. 화면을 새로고침해 주세요.", response.status);
        try { return await response.json(); }
        catch (_) { throw new WorkspaceMemberRemovalError("로그인·멤버 응답을 확인하지 못해 강퇴 요청을 보내지 않았어요."); }
    }
    async function currentUser() {
        const user = await read("/api/v1/auth/me");
        if (user?.id !== expectedUserId) throw new WorkspaceMemberRemovalError("로그인 계정이 바뀌었어요. 화면을 새로고침해 주세요.", 401);
        return user;
    }
    await currentUser();
    const detail = await read(`/api/v1/workspaces/${workspaceId}`);
    if (detail?.id !== workspaceId || !canRemoveWorkspaceMember(detail, expectedUserId, userId)) {
        throw new WorkspaceMemberRemovalError("생성자 권한 또는 강퇴할 멤버가 변경됐어요. 목록을 새로고침해 주세요.", 403);
    }
    const user = await currentUser();
    if (typeof user.csrfToken !== "string" || !user.csrfToken.trim() || /[\r\n]/.test(user.csrfToken)) {
        throw new WorkspaceMemberRemovalError("보안 토큰을 확인할 수 없어요. 화면을 새로고침해 주세요.", 403);
    }
    signal?.throwIfAborted();
    const unknown = "강퇴 결과를 확인하지 못했어요. 멤버 목록을 새로고침해 처리 여부를 확인해 주세요.";
    let response;
    try {
        response = await fetchImpl(`/api/v1/workspaces/${workspaceId}/members/${userId}`, {
            method: "DELETE", credentials: "same-origin", cache: "no-store", redirect: "error",
            headers: {"X-CSRF-TOKEN": user.csrfToken}, signal
        });
    } catch (_) { throw new WorkspaceMemberRemovalError(unknown); }
    if (response.ok && response.status === 204) return;
    const messages = {
        400: "강퇴할 멤버 정보를 확인해 주세요.",
        401: "로그인이 만료됐어요. 다시 로그인해 주세요.",
        403: "강퇴 권한이 없거나 보안 토큰이 만료됐어요. 화면을 새로고침해 주세요.",
        404: "강퇴할 멤버를 찾을 수 없어요. 목록을 새로고침해 주세요."
    };
    throw new WorkspaceMemberRemovalError(messages[response.status] || unknown, response.status);
}
