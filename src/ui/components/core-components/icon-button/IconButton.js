import React from 'react';
import CloseIcon from '../icons/CloseIcon';
import style from './IconButton.css';
import AddIcon from '../icons/AddIcon';
import SettingsIcon from '../icons/SettingsIcon';
import DashboardIcon from '../icons/DashboardIcon';
import GridListIcon from '../icons/GridListIcon';
import SuffleIcon from '../icons/SuffleIcon';
import RepeatPlayIcon from '../icons/RepeatPlayIcon';
import AutoPlayIcon from '../icons/AutoPlayIcon';
import CollectionBrowwerIcon from '../icons/CollectionBrowserIcon';
import InfoIcon from '../icons/InfoIcon';
import AiIcon from '../icons/AiIcon';
import TimelineViewIcon from '../icons/TimelineViewIcon';
import FaceEditIcon from '../icons/FaceEditIcon';
import RevealIcon from '../icons/RevealIcon';
import RotateIcon from '../icons/RotateIcon';
import ExpandIcon from '../icons/ExpandIcon';

const icons = {
    edit: <span>✎</span>,
    faceEdit: <FaceEditIcon />,
    close: <CloseIcon />,
    add: <AddIcon />,
    settings: <SettingsIcon />,
    dashboard: <DashboardIcon />,
    gridList: <GridListIcon />,
    collectionBrowser: <CollectionBrowwerIcon />,
    listView: <span>☰</span>,
    gridView: <span>☷</span>,
    play: <span>▷</span>,
    pause: <span>∥</span>,
    check: <span>✓</span>,
    shuffle: <SuffleIcon />,
    autoPlay: <AutoPlayIcon />,
    repeatPlay: <RepeatPlayIcon />,
    info: <InfoIcon />,
    ai: <AiIcon />,
    expand: <ExpandIcon />,
    refresh: <span>↺</span>,
    eject: <span>⏏</span>,
    timeline: <TimelineViewIcon />,
    representativeSelected: <span>★</span>,
    representativeUnselected: <span>☆</span>,
    reveal: <RevealIcon />,
    rotate: <RotateIcon />,
};

const IconButton = React.forwardRef(
    (
        { icon, overrideClass = '', onClick, isSelected = false, title = '', tabIndex = 0, isfocused = 'false', onKeyDown, ...props },
        ref,
    ) => {
        const buttonClass = `${style.iconButton} ${overrideClass} ${isSelected ? style.isSelected : ''}`;

        return (
            <button
                ref={ref}
                className={buttonClass}
                onClick={onClick}
                title={title}
                tabIndex={tabIndex}
                isfocused={isfocused}
                onKeyDown={onKeyDown}
                {...props} // ← This allows aria-label, data-*, etc.
            >
                {icons[icon]}
            </button>
        );
    },
);

export default IconButton;
