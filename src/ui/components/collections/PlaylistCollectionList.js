import React, { useEffect, useId, useMemo, useState } from 'react';
import style from './Collections.css';
import PlaylistIcon from '__components/core-components/icons/PlaylistIcon';
import useTreeControl from '../../utils/useTreeControl';

const PlaylistCollectionList = ({
    collection = [],
    onCollectionItemClick = () => {},
    collectionHeader = '',
    isSingleCollection = false,
    selectedItemId = null,
    collectionsName = '',
    contextMenuClick,
    collectionItemContextMenuClick,
    headerControls = null,
    isCollapsed = false,
    onToggleCollapse = null,
    onCollectionDoubleClick = () => {},
}) => {
    let collectionWrapperClass = isSingleCollection ? style.singleCollectionWrapper : style.collectionWrapper;
    const treeId = useId().replace(/:/g, '');
    const [isListCollapsed, setIsListCollapsed] = useState(isCollapsed);

    useEffect(() => {
        setIsListCollapsed(isCollapsed);
    }, [isCollapsed]);

    const treeItems = useMemo(() => {
        if (isListCollapsed) return [];

        return collection.map((item) => ({
            id: `${treeId}-playlist-${item.id}`,
            type: 'playlist',
            item,
        }));
    }, [collection, isListCollapsed, treeId]);

    const selectedTreeItemId = useMemo(() => {
        if (!selectedItemId) return null;

        return treeItems.find((treeItem) => treeItem.item.id === selectedItemId)?.id || null;
    }, [selectedItemId, treeItems]);

    const { activeTreeItemId, handleTreeBlur, handleTreeFocus, handleTreeKeyDown, setActiveTreeItemId } = useTreeControl({
        treeItems,
        defaultActiveTreeItemId: selectedTreeItemId,
        onActivate: (treeItem) => {
            if (!treeItem) return;

            onCollectionItemClick(treeItem.item, collectionsName);
        },
    });

    const handleToggleCollapse = () => {
        if (onToggleCollapse) {
            onToggleCollapse();
            return;
        }

        setIsListCollapsed((currentIsListCollapsed) => !currentIsListCollapsed);
    };

    return (
        <>
            <div className={style.collections}>
                <div className={style.collectionHeader} onContextMenu={contextMenuClick} showcaret={isListCollapsed ? 'true' : 'false'}>
                    <div
                        className={style.collectionHeaderText}
                        onClick={handleToggleCollapse}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                                handleToggleCollapse();
                            }
                        }}
                        tabIndex={0}
                    >
                        {collectionHeader}
                    </div>
                    <div className={style.collectionHeaderControls}>{headerControls}</div>
                </div>

                {!isListCollapsed && (
                    <div
                        className={style.collectionTree}
                        role="tree"
                        tabIndex={0}
                        aria-label={`${collectionHeader || collectionsName || 'Playlists'} list`}
                        aria-activedescendant={activeTreeItemId || undefined}
                        onFocus={handleTreeFocus}
                        onBlur={handleTreeBlur}
                        onKeyDown={handleTreeKeyDown}
                    >
                        <ul className={collectionWrapperClass}>
                            {collection.map((item) => {
                                const isSelectedItem = selectedItemId && selectedItemId === item.id;
                                const playlistTreeItemId = `${treeId}-playlist-${item.id}`;
                                const listClass = `${style.collectionListItem} ${isSelectedItem && style.selectedItem} ${
                                    item.isHidden && style.isHidden
                                }`;

                                return (
                                    <li
                                        id={playlistTreeItemId}
                                        className={listClass}
                                        key={item.id}
                                        title={item.label}
                                        isfocused={activeTreeItemId === playlistTreeItemId ? 'true' : undefined}
                                        onClick={() => {
                                            setActiveTreeItemId(playlistTreeItemId);
                                            onCollectionItemClick(item, collectionsName);
                                        }}
                                        onDoubleClick={() => onCollectionDoubleClick(item)}
                                        onContextMenu={(e) => collectionItemContextMenuClick && collectionItemContextMenuClick(e, item)}
                                    >
                                        <PlaylistIcon isInline={true} />
                                        <span className={style.collectionlabel}>{item.label}</span>
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                )}
            </div>
        </>
    );
};

export default PlaylistCollectionList;
