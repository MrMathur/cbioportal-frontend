import * as React from 'react';
import { observer } from 'mobx-react';
import { STUDY_CONDITIONS, StudyCondition, studySession } from './studySession';
import { StudyLogger } from './studyLogger';
import { getChatServerBase } from './chatServerBase';
import './StudyPanel.scss';

// The researcher's controls for a user-study session, at the top right of
// the page. Study mode runs the three conditions (dashboard only, chat only,
// the sidebar prototype) in logged blocks; outside it the page has the full
// prototype and logs nothing. Starting and ending a block, and switching the
// condition or mode during one, ask for confirmation first, so a misclick
// can't end a participant's block. Each block's analysis report (its log
// from the portal and the chat) is written when the block ends, for the
// researcher.

const BLOCKS = ['1', '2', '3'];

interface Readiness {
    ok: boolean;
    message?: string;
}

interface Confirmation {
    message: string;
    action: string;
    onConfirm: () => void;
    // Whether to show the assistant's readiness (when starting a block that
    // has a chat).
    showReadiness?: boolean;
}

function conditionLabel(condition: StudyCondition): string {
    return (
        STUDY_CONDITIONS.find(c => c.value === condition)?.label ?? condition
    );
}

function nextBlock(block: string): string {
    const i = BLOCKS.indexOf(block);
    return i >= 0 && i < BLOCKS.length - 1 ? BLOCKS[i + 1] : block;
}

const StudyPanel: React.FunctionComponent = observer(() => {
    const [open, setOpen] = React.useState(false);
    const [participant, setParticipant] = React.useState(
        studySession.participant
    );
    const [block, setBlock] = React.useState(studySession.block);
    const [topic, setTopic] = React.useState(studySession.topic);
    const [finalQuestion, setFinalQuestion] = React.useState('');
    const [findings, setFindings] = React.useState('');
    const [saved, setSaved] = React.useState(false);
    const [hint, setHint] = React.useState('');
    const [confirmation, setConfirmation] = React.useState<
        Confirmation | undefined
    >();
    const [readiness, setReadiness] = React.useState<Readiness | undefined>();
    const [checking, setChecking] = React.useState(false);
    const [reports, setReports] = React.useState<string[]>([]);

    const { studyMode, running } = studySession;
    const condition = studySession.condition;
    const hasChat = condition !== 'dashboard';

    // Page views and clicks are logged in every condition, while the panel
    // (always mounted) is.
    React.useEffect(() => {
        const logger = new StudyLogger();
        logger.start();
        return () => logger.stop();
    }, []);

    const checkReadiness = React.useCallback((fresh = false) => {
        setChecking(true);
        fetch(
            `${getChatServerBase()}/api/chat/study/ready${
                fresh ? '?fresh=1' : ''
            }`
        )
            .then(res => res.json())
            .then((value: Readiness) => setReadiness(value))
            .catch(() =>
                setReadiness({
                    ok: false,
                    message:
                        "The chat server isn't running: start it before the block.",
                })
            )
            .finally(() => setChecking(false));
    }, []);

    const loadReports = React.useCallback(() => {
        const who = studySession.participant;
        if (!who) {
            setReports([]);
            return;
        }
        fetch(
            `${getChatServerBase()}/api/chat/study/reports?${new URLSearchParams(
                { participant: who }
            )}`
        )
            .then(res => res.json())
            .then(({ blocks }) =>
                setReports(Array.isArray(blocks) ? blocks : [])
            )
            .catch(() => setReports([]));
    }, []);

    React.useEffect(() => {
        if (!open || !studyMode) return;
        if (hasChat) checkReadiness();
        loadReports();
    }, [open, studyMode, hasChat, checkReadiness, loadReports]);

    const ask = (c: Confirmation) => {
        setHint('');
        setConfirmation(c);
    };

    const requestStart = () => {
        if (!participant.trim()) {
            setHint('Enter a participant code first.');
            setOpen(true);
            return;
        }
        if (hasChat) checkReadiness();
        ask({
            message: `Start block ${block} for ${participant.trim()}: ${conditionLabel(
                condition
            )}${topic.trim() ? `, ${topic.trim()}` : ''}? Logging starts${
                hasChat ? ' and the chat starts empty' : ''
            }.`,
            action: 'Start block',
            showReadiness: hasChat,
            onConfirm: () => {
                studySession.startBlock({
                    participant,
                    block,
                    topic,
                    condition,
                });
                setFinalQuestion('');
                setFindings('');
                setSaved(false);
                setOpen(false);
            },
        });
    };

    const requestStop = () =>
        ask({
            message: `End block ${studySession.block} for ${studySession.participant}? Logging stops and the block's report is written.`,
            action: 'End block',
            onConfirm: () => {
                const ended = studySession.block;
                studySession.endBlock();
                setBlock(nextBlock(ended));
                // The report appears once the server has written it.
                setTimeout(loadReports, 1500);
            },
        });

    const requestCondition = (next: StudyCondition) => {
        if (!running) {
            studySession.setCondition(next);
            return;
        }
        ask({
            message: `Switch to ${conditionLabel(next)} during block ${
                studySession.block
            }? ${
                next === 'dashboard'
                    ? 'The chat closes.'
                    : 'The chat starts empty.'
            }`,
            action: 'Switch',
            onConfirm: () => studySession.setCondition(next),
        });
    };

    const requestStudyMode = (on: boolean) => {
        if (!running) {
            studySession.setStudyMode(on);
            return;
        }
        ask({
            message: `Leave study mode? This ends block ${studySession.block} for ${studySession.participant}.`,
            action: 'Leave study mode',
            onConfirm: () => studySession.setStudyMode(on),
        });
    };

    const saveAnswer = () => {
        studySession.recordAnswer(finalQuestion, findings);
        setSaved(true);
    };

    const label = !studyMode
        ? 'Study mode off'
        : running
        ? `${studySession.participant} · Block ${
              studySession.block
          } · ${conditionLabel(condition)}`
        : `Study mode · ${conditionLabel(condition)}`;

    const readinessLine = checking ? (
        <span className="study-panel-muted">Checking the assistant…</span>
    ) : readiness?.ok ? (
        <span className="study-panel-ok">Assistant ready</span>
    ) : readiness ? (
        <span className="study-panel-warning">
            <i className="fa fa-exclamation-triangle" aria-hidden="true" />{' '}
            {readiness.message ?? "The assistant can't reply."}
        </span>
    ) : null;

    return (
        <div className="study-panel">
            <div className="study-panel-bar">
                {studyMode && (
                    <>
                        <button
                            type="button"
                            className="study-panel-action"
                            onClick={requestStart}
                            disabled={running}
                            title="Start a block"
                        >
                            <i className="fa fa-play" aria-hidden="true" />{' '}
                            Start
                        </button>
                        <button
                            type="button"
                            className="study-panel-action"
                            onClick={requestStop}
                            disabled={!running}
                            title="End the block"
                        >
                            <i className="fa fa-stop" aria-hidden="true" /> Stop
                        </button>
                    </>
                )}
                <button
                    type="button"
                    className="study-panel-toggle"
                    onClick={() => {
                        setOpen(!open);
                        setConfirmation(undefined);
                    }}
                    aria-expanded={open}
                    title="User study controls"
                >
                    {studyMode && (
                        <span
                            className={`study-panel-dot ${
                                running ? 'running' : ''
                            }`}
                            title={running ? 'Logging on' : 'Logging off'}
                            aria-label={running ? 'Logging on' : 'Logging off'}
                        />
                    )}
                    {label}
                    <i
                        className={`fa fa-caret-${open ? 'up' : 'down'}`}
                        aria-hidden="true"
                    />
                </button>
            </div>

            {confirmation && (
                <div className="study-panel-body" role="alertdialog">
                    <span>{confirmation.message}</span>
                    {confirmation.showReadiness && readinessLine}
                    <div className="study-panel-buttons">
                        <button
                            type="button"
                            className="btn btn-primary btn-xs"
                            onClick={() => {
                                const { onConfirm } = confirmation;
                                setConfirmation(undefined);
                                onConfirm();
                            }}
                        >
                            {confirmation.action}
                        </button>
                        <button
                            type="button"
                            className="btn btn-default btn-xs"
                            onClick={() => setConfirmation(undefined)}
                        >
                            Cancel
                        </button>
                    </div>
                </div>
            )}

            {open && !confirmation && (
                <div className="study-panel-body">
                    <label className="study-panel-check">
                        <input
                            type="checkbox"
                            checked={studyMode}
                            onChange={e => requestStudyMode(e.target.checked)}
                        />
                        Study mode
                    </label>
                    {!studyMode && (
                        <span className="study-panel-muted">
                            Off: the full prototype, with no conditions and no
                            logging.
                        </span>
                    )}

                    {studyMode && (
                        <>
                            <label>
                                Condition
                                <select
                                    value={condition}
                                    onChange={e =>
                                        requestCondition(
                                            e.target.value as StudyCondition
                                        )
                                    }
                                >
                                    {STUDY_CONDITIONS.map(c => (
                                        <option key={c.value} value={c.value}>
                                            {c.label}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <div className="study-panel-row">
                                <label>
                                    Participant
                                    <input
                                        value={participant}
                                        onChange={e => {
                                            setParticipant(e.target.value);
                                            setHint('');
                                        }}
                                        placeholder="P01"
                                        disabled={running}
                                    />
                                </label>
                                <label className="study-panel-narrow">
                                    Block
                                    <select
                                        value={block}
                                        onChange={e => setBlock(e.target.value)}
                                        disabled={running}
                                    >
                                        {BLOCKS.map(b => (
                                            <option key={b} value={b}>
                                                {b}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            </div>
                            <label>
                                Topic (gene and cancer type)
                                <input
                                    value={topic}
                                    onChange={e => setTopic(e.target.value)}
                                    placeholder="e.g. KRAS · lung adenocarcinoma"
                                    disabled={running}
                                />
                            </label>
                            {hint && (
                                <span className="study-panel-warning">
                                    {hint}
                                </span>
                            )}
                            {hasChat && (
                                <div className="study-panel-status">
                                    {readinessLine}
                                    {!checking && (
                                        <button
                                            type="button"
                                            className="btn btn-link btn-xs"
                                            onClick={() => checkReadiness(true)}
                                        >
                                            Check again
                                        </button>
                                    )}
                                </div>
                            )}
                        </>
                    )}

                    {studyMode && !running && studySession.ended && (
                        <div className="study-panel-section">
                            <strong>
                                Participant's answer (block {studySession.block}
                                )
                            </strong>
                            <label>
                                Final research question
                                <textarea
                                    rows={2}
                                    value={finalQuestion}
                                    onChange={e => {
                                        setFinalQuestion(e.target.value);
                                        setSaved(false);
                                    }}
                                />
                            </label>
                            <label>
                                Findings
                                <textarea
                                    rows={3}
                                    value={findings}
                                    onChange={e => {
                                        setFindings(e.target.value);
                                        setSaved(false);
                                    }}
                                />
                            </label>
                            <button
                                type="button"
                                className="btn btn-default btn-xs"
                                onClick={saveAnswer}
                                disabled={
                                    !finalQuestion.trim() && !findings.trim()
                                }
                            >
                                {saved ? 'Saved' : 'Save answer'}
                            </button>
                        </div>
                    )}

                    {studyMode && studySession.participant && (
                        <div className="study-panel-section">
                            <strong>
                                Analysis reports for {studySession.participant}
                            </strong>
                            {reports.length === 0 ? (
                                <span className="study-panel-muted">
                                    Written when a block ends, for analysis.
                                </span>
                            ) : (
                                reports.map(b => (
                                    <div key={b} className="study-panel-links">
                                        <a
                                            href={studySession.reportUrl(b)}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                        >
                                            Block {b}
                                        </a>
                                        <a
                                            href={studySession.reportUrl(
                                                b,
                                                true
                                            )}
                                        >
                                            Download
                                        </a>
                                    </div>
                                ))
                            )}
                            <strong>All blocks' log</strong>
                            <div className="study-panel-links">
                                <a href={studySession.exportUrl('md')}>
                                    Timeline (.md)
                                </a>
                                <a href={studySession.exportUrl('csv')}>
                                    Events (.csv)
                                </a>
                                <a href={studySession.exportUrl('jsonl')}>
                                    Raw (.jsonl)
                                </a>
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
});

export default StudyPanel;
