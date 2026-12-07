import React, { useEffect, useState } from 'react';
import ipcChannels from '__constants/ipcChannels';
import mainThreadEvents from '__events/mainThreadEvents';
import Button from '__components/core-components/button/Button';
import style from './BackgroundProcess.css';

const activeProcessStatuses = new Set(['processing', 'paused', 'stopping']);

const processDescByEvent = {
    [mainThreadEvents.ON_BATCH_THUMBNAIL_PROCESS]: 'Generating Thumbnails',
    [mainThreadEvents.ON_BATCH_PREVIEW_PROCESS]: 'Generating video previews',
    [mainThreadEvents.ON_BATCH_FACE_EXTRACTION_PROCESS]: 'Detection faces',
    [mainThreadEvents.ON_BATCH_DESCRIPTION_PROCESS]: 'Generating descriptions',
    [mainThreadEvents.ON_IMPORT_ERROR_CONVERT_AND_IMPORT_PROCESS]: 'Import error processing',
};

const getCount = (items = []) => (Array.isArray(items) ? items.length : 0);

const BackgroundProcess = () => {
    const [processState, setProcessState] = useState(null);
    const [showDetails, setShowDetails] = useState(false);

    useEffect(() => {
        const eventStreamHandler = (message) => {
            const processDesc = processDescByEvent[message.event];

            if (!processDesc) {
                return;
            }

            setProcessState({
                ...(message.data || {}),
                processDesc,
                event: message.event,
            });
        };

        window.api.receive(ipcChannels.EVENT_STREAM, eventStreamHandler);

        return () => {
            window.api.stop(ipcChannels.EVENT_STREAM, eventStreamHandler);
        };
    }, []);

    if (!processState || !activeProcessStatuses.has(processState.status)) {
        return null;
    }

    const completedCount = getCount(processState.result?.completed);
    const failedCount = getCount(processState.result?.failed);
    const cancelledCount = getCount(processState.result?.cancelled);

    return (
        <div className={style.backgroundProcess}>
            <Button
                onClick={() => setShowDetails(!showDetails)}
                type="primary"
                processing={processState.status === 'processing'}
                title={processState.processDesc}
            >
                {' '}
            </Button>

            {showDetails && (
                <div className={style.processDetails}>
                    <div className={style.header}>{processState.processDesc}</div>
                    <div className={style.row}>
                        <span>Status</span>
                        <strong>{processState.status}</strong>
                    </div>
                    <div className={style.row}>
                        <span>Current task</span>
                        <strong>{processState.progress?.message || 'Working...'}</strong>
                    </div>
                    <div className={style.row}>
                        <span>Queue</span>
                        <strong>{processState.progress?.queueSize || 0}</strong>
                    </div>
                    {processState.progress?.currentMediaId && (
                        <div className={style.row}>
                            <span>Current media</span>
                            <strong>{processState.progress.currentMediaId}</strong>
                        </div>
                    )}
                    <div className={style.summary}>
                        <span>Done: {completedCount}</span>
                        <span>Failed: {failedCount}</span>
                        <span>Cancelled: {cancelledCount}</span>
                    </div>
                    {processState.error && <div className={style.error}>{processState.error}</div>}
                </div>
            )}
        </div>
    );
};

export default BackgroundProcess;
