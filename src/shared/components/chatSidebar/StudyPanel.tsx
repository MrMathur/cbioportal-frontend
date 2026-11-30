import * as React from 'react';
import { observer } from 'mobx-react';
import { STUDY_CONDITIONS, StudyCondition, studySession } from './studySession';
import { StudyLogger } from './studyLogger';
import './StudyPanel.scss';

// The researcher's controls for a user-study session, at the top right of
// the page: the participant, block, topic and condition (dashboard only,
// chat only, or the sidebar prototype), starting and ending a block, the
// participant's final answer, and the session's log to download.

const BLOCKS = ['1', '2', '3'];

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

    // Page views and clicks are logged in every condition, while the panel
    // (always mounted) is.
    React.useEffect(() => {
        const logger = new StudyLogger();
        logger.start();
        return () => logger.stop();
    }, []);

    const conditionLabel =
        STUDY_CONDITIONS.find(c => c.value === studySession.condition)?.label ??
        studySession.condition;
    const running = studySession.running;

    const start = () => {
        if (!participant.trim()) return;
        studySession.startBlock({
            participant,
            block,
            topic,
            condition: studySession.condition,
        });
        setFinalQuestion('');
        setFindings('');
        setSaved(false);
        setOpen(false);
    };

    const saveAnswer = () => {
        studySession.recordAnswer(finalQuestion, findings);
        setSaved(true);
    };

    return (
        <div className="study-panel">
            <button
                type="button"
                className="study-panel-toggle"
                onClick={() => setOpen(!open)}
                aria-expanded={open}
                title="User study controls"
            >
                <span
                    className={`study-panel-dot ${running ? 'running' : ''}`}
                    aria-hidden="true"
                />
                {running
                    ? `${studySession.participant} · Block ${studySession.block} · ${conditionLabel}`
                    : conditionLabel}
                <i
                    className={`fa fa-caret-${open ? 'up' : 'down'}`}
                    aria-hidden="true"
                />
            </button>
            {open && (
                <div className="study-panel-body">
                    <label>
                        Condition
                        <select
                            value={studySession.condition}
                            onChange={e =>
                                studySession.setCondition(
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
                                onChange={e => setParticipant(e.target.value)}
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
                    {running ? (
                        <button
                            type="button"
                            className="btn btn-default btn-xs"
                            onClick={() => studySession.endBlock()}
                        >
                            End block
                        </button>
                    ) : (
                        <button
                            type="button"
                            className="btn btn-primary btn-xs"
                            onClick={start}
                            disabled={!participant.trim()}
                            title={
                                participant.trim()
                                    ? 'Starts logging this block, with a new chat'
                                    : 'Enter a participant code first'
                            }
                        >
                            Start block
                        </button>
                    )}

                    {!running && studySession.ended && (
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

                    {studySession.participant && (
                        <div className="study-panel-section">
                            <strong>Log for {studySession.participant}</strong>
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
