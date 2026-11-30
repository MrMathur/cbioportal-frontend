import {
    guidanceParticipant,
    guidanceSessionId,
    pageContextEnabled,
    studyBlock,
    studyCondition,
} from './guidanceFlags';

// Client-side events for the research log (the server's guidanceLog.ts), next
// to the classifications and chat turns the server writes itself. Written in
// both study conditions; outside a study only with the guided assistant on.
export type GuidanceEvent =
    | 'slot_edit'
    | 'aim_edit'
    | 'question_edit'
    | 'restore'
    | 'topic_change'
    | 'option_pick'
    | 'send_question'
    | 'page_action'
    | 'portal_navigation'
    | 'badge_plan'
    | 'badge_mismatch'
    | 'badge_click'
    | 'part_select'
    | 'page_update_sent'
    | 'slot_answer_sent'
    | 'report_generated';

export function logGuidanceEvent(
    event: GuidanceEvent,
    threadId: string | undefined,
    payload: Record<string, unknown>
): void {
    if (!pageContextEnabled) return;
    fetch('/api/chat/log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            event,
            sessionId: guidanceSessionId,
            participant: guidanceParticipant,
            condition: studyCondition,
            block: studyBlock,
            threadId: threadId ?? '',
            payload,
        }),
        keepalive: true,
    }).catch(err => {
        console.warn('[chat-sidebar] guidance log failed', err);
    });
}

/** What every chat request carries for the log: who, in which block. */
export function studyRequestFields(): Record<string, string> | undefined {
    if (!pageContextEnabled) return undefined;
    return {
        sessionId: guidanceSessionId,
        participant: guidanceParticipant,
        condition: studyCondition,
        block: studyBlock,
    };
}
