import React, { useEffect, useState } from 'react';
import ipcChannels from '__constants/ipcChannels';
import mainThreadEvents from '__events/mainThreadEvents';
import Button from '__components/core-components/button/Button';
import style from './BackgroundProcess.css';
import formStyles from '__styles/forms.css';
import batchProcessStates from '__constants/batchProcessStates';

const activeProcessStatuses = new Set(['processing', 'paused', 'stopping']);

const processDescByEvent = {
    [mainThreadEvents.ON_BATCH_THUMBNAIL_PROCESS]: 'Generating Thumbnails',
    [mainThreadEvents.ON_BATCH_PREVIEW_PROCESS]: 'Generating previews',
    [mainThreadEvents.ON_BATCH_FACE_EXTRACTION_PROCESS]: 'Detection faces',
    [mainThreadEvents.ON_BATCH_DESCRIPTION_PROCESS]: 'Generating descriptions',
    [mainThreadEvents.ON_IMPORT_ERROR_CONVERT_AND_IMPORT_PROCESS]: 'Import error processing',
};

const stopApiMap = {
    [mainThreadEvents.ON_BATCH_PREVIEW_PROCESS]: window.api.stopBatchVideoPreviewGeneration,
    [mainThreadEvents.ON_BATCH_THUMBNAIL_PROCESS]: window.api.stopThumbnailsBatchProcessing,
};

const BackgroundProcess = () => {
    const [processState, setProcessState] = useState(null);
    const [showDetails, setShowDetails] = useState(false);

    const stopCurrentProcess = () => {
        if (stopApiMap[processState.event]) {
            stopApiMap[processState.event]();
        }
    };

    useEffect(() => {
        const eventStreamHandler = (message) => {
            const processDesc = processDescByEvent[message.event];

            if (!processDesc) {
                return;
            }

            setProcessState({
                ...(message.data || {}),
                event: message.event,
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

    const progressPercentage = Math.ceil(parseFloat((processState.progress?.currentIndex * 100) / processState.progress.totalItems, 10));

    return (
        <div className={style.backgroundProcess}>
            <button
                onClick={() => setShowDetails(!showDetails)}
                title={processState.processDesc}
                className={style.backgroundProcessIconButton}
            >
                <span className={style.processingIcon}>⚙</span>
            </button>

            {showDetails && (
                <div className={style.processDetails}>
                    <div className={style.statusHeader}>
                        <div className={style.header}>{processState.processDesc}</div>
                        <div className={style.statusBadge}>{processState.status}</div>
                    </div>

                    <div className={style.row}>
                        <progress className={formStyles.progressbar} value={progressPercentage} max="100"></progress> {progressPercentage}%
                    </div>

                    <div className={style.row}>
                        <strong>{processState.progress?.message}</strong>
                    </div>

                    {processState.error && <div className={style.error}>{processState.error}</div>}
                    <div className={style.actionControls}>
                        {processState.pausable && (
                            <div>
                                {processState.status === batchProcessStates.PROCESSING && <Button>Pause</Button>}
                                <Button>Resume</Button>
                            </div>
                        )}

                        <div>
                            <Button onClick={() => stopCurrentProcess()}>Stop</Button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default BackgroundProcess;
