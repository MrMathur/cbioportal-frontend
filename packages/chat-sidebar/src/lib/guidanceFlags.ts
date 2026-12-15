// The guided assistant (request classification, research question levels,
// earlier questions) is opt-in. The host passes its flags in this iframe's
// URL; the iframe's own localStorage works too, for the dev server opened on
// its own.

function readFlag(param: string, storageKey: string): boolean {
    if (new URLSearchParams(window.location.search).get(param) === '1') {
        return true;
    }
    try {
        return localStorage.getItem(storageKey) === '1';
    } catch {
        return false;
    }
}

const params = new URLSearchParams(window.location.search);

// The user-study condition the host runs this sidebar in: 'chat' (the chat
// alone, which still opens pages and answers the user's steps on the page)
// or 'prototype' (the full guided assistant). Empty outside a study, where
// the guidance flag decides.
export type StudyCondition = 'chat' | 'prototype' | '';
const conditionParam = params.get('condition');
export const studyCondition: StudyCondition =
    conditionParam === 'chat' || conditionParam === 'prototype'
        ? conditionParam
        : '';
export const chatOnly = studyCondition === 'chat';

// In a user study (either condition with a sidebar), participants see only
// the block's chat: no model picker, no new chat and no list of other chats.
// The prototype keeps its research report button.
export const studyMode = studyCondition !== '';

export const guidanceEnabled =
    studyCondition === 'prototype' ||
    (studyCondition === '' && readFlag('guidance', 'chat-sidebar:guidance'));

// The page is followed (catalog, page steps) in both study conditions.
export const pageContextEnabled = guidanceEnabled || chatOnly;

// The study block (participant, block number and topic) and its session id,
// set by the host's study panel; a new block starts a new chat.
export const studyBlock = params.get('block') ?? '';
export const studyTopic = params.get('topic') ?? '';
export const studySession = params.get('session') ?? '';

// The per-reply classification badge, for checking the classifier. Kept
// separate so study participants never see it.
export const guidanceDebug =
    guidanceEnabled && readFlag('guidanceDebug', 'chat-sidebar:guidanceDebug');

const SESSION_KEY = 'chat-sidebar:guidanceSession';

function readSessionId(): string {
    try {
        const existing = sessionStorage.getItem(SESSION_KEY);
        if (existing) return existing;
        const id = crypto.randomUUID();
        sessionStorage.setItem(SESSION_KEY, id);
        return id;
    } catch {
        return crypto.randomUUID();
    }
}

// The study block's session, or one per browser tab session; ties the log's
// events together.
export const guidanceSessionId =
    studySession || (pageContextEnabled ? readSessionId() : '');

// Optional participant code for a user study, passed by the host from its
// own localStorage (chat-sidebar:participant).
export const guidanceParticipant =
    new URLSearchParams(window.location.search).get('participant') ?? '';

// The chat answers filter changes the user makes on the page (on unless the
// portal's localStorage has chat-sidebar:pageUpdates = '0', passed on by the
// host, or the iframe's own localStorage does).
export const pageUpdatesEnabled =
    pageContextEnabled &&
    new URLSearchParams(window.location.search).get('pageUpdates') !== '0' &&
    (() => {
        try {
            return localStorage.getItem('chat-sidebar:pageUpdates') !== '0';
        } catch {
            return true;
        }
    })();
