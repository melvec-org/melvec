import React, { useEffect, useId, useMemo, useRef } from 'react';
import CollectionIcon from '__components/core-components/icons/CollectionIcon';
import style from './Collections.css';
import systemConfig from '__configs/systemConfig';
import useFileCollectionList from './useFileCollectionList';
import useTreeControl from '../../utils/useTreeControl';

const DEFAULT_YEAR_COLLAPSE_THRESHOLD = 40;

const getYearLabel = (year) => (year === systemConfig.DEFAULT_COLLECTION_YEAR ? '🦕 Ice Age' : year);
const getYearAriaLabel = (year) => (year === systemConfig.DEFAULT_COLLECTION_YEAR ? 'Ice Age' : year);

const FileCollectionList = ({
    collection = [],
    onCollectionItemClick = () => {},
    collectionHeader = '',
    isSingleCollection = false,
    selectedItemId = null,
    collectionToReveal = null,
    collectionsName = '',
    contextMenuClick,
    collectionItemContextMenuClick,
    headerControls = null,
    isCollapsed = false,
    onToggleCollapse = null,
    onCollectionDoubleClick = () => {},
    yearCollapseThreshold = DEFAULT_YEAR_COLLAPSE_THRESHOLD,
}) => {
    const {
        collectionWrapperClass,
        collectionWithYear,
        getCollectionItemClassName,
        getYearExpandedState,
        handleToggleCollapse,
        shouldCollapseYears,
        toggleYear,
    } = useFileCollectionList({
        collection,
        isSingleCollection,
        selectedItemId,
        collectionToReveal,
        onToggleCollapse,
        yearCollapseThreshold,
    });

    const collectionsWrapperRef = useRef(null);
    const collectionTreeRef = useRef(null);
    const treeId = useId().replace(/:/g, '');

    const treeItems = useMemo(() => {
        if (isCollapsed) return [];

        return collectionWithYear.reduce((items, collections) => {
            const isYearExpanded = getYearExpandedState(collections.year);

            const yearTreeItemId = `${treeId}-year-${collections.year}`;

            if (shouldCollapseYears && !isNaN(collections.year)) {
                items.push({
                    id: yearTreeItemId,
                    type: 'year',
                    year: collections.year,
                    canExpand: true,
                    isExpanded: isYearExpanded,
                });
            }

            if (isYearExpanded) {
                collections.items.forEach((item) => {
                    items.push({
                        id: `${treeId}-collection-${item.id}`,
                        type: 'collection',
                        parentId: shouldCollapseYears ? yearTreeItemId : null,
                        item,
                    });
                });
            }

            return items;
        }, []);
    }, [collectionWithYear, getYearExpandedState, isCollapsed, shouldCollapseYears, treeId]);

    const selectedTreeItemId = useMemo(() => {
        if (!selectedItemId) return null;

        return treeItems.find((treeItem) => treeItem.type === 'collection' && treeItem.item.id === selectedItemId)?.id || null;
    }, [selectedItemId, treeItems]);

    const { activeTreeItemId, handleTreeBlur, handleTreeFocus, handleTreeKeyDown, setActiveTreeItemId } = useTreeControl({
        treeItems,
        defaultActiveTreeItemId: selectedTreeItemId,
        onActivate: (treeItem) => {
            if (!treeItem) return;

            if (treeItem.type === 'year' && treeItem.canExpand) {
                toggleYear(treeItem.year);
                return;
            }

            if (treeItem.type === 'collection') {
                onCollectionItemClick(treeItem.item, collectionsName);
            }
        },
        onExpand: (treeItem) => toggleYear(treeItem.year),
        onCollapse: (treeItem) => toggleYear(treeItem.year),
    });

    useEffect(() => {
        if (!collectionToReveal?.id || isCollapsed) return;

        // Defer the scroll by one macrotask so year expansion/layout changes can settle.
        const scrollTimeoutId = setTimeout(() => {
            const collectionItemElement = collectionsWrapperRef.current?.querySelector(`[data-id="${collectionToReveal.id}"]`);

            collectionItemElement?.scrollIntoView({
                behavior: 'auto',
                block: 'center',
                inline: 'nearest',
            });
        }, 1);

        return () => clearTimeout(scrollTimeoutId);
    }, [collectionToReveal?.id, collectionWithYear, isCollapsed]);

    useEffect(() => {
        if (!activeTreeItemId || isCollapsed) return;

        const activeTreeItemElement = document.getElementById(activeTreeItemId);
        if (!activeTreeItemElement || !collectionTreeRef.current?.contains(activeTreeItemElement)) return;

        activeTreeItemElement.scrollIntoView({
            behavior: 'auto',
            block: 'nearest',
            inline: 'nearest',
        });
    }, [activeTreeItemId, isCollapsed]);

    return (
        <>
            <div className={style.collections} ref={collectionsWrapperRef}>
                <div className={style.collectionHeader} onContextMenu={contextMenuClick} showcaret={isCollapsed ? 'true' : 'false'}>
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

                {!isCollapsed && (
                    <div
                        ref={collectionTreeRef}
                        className={style.collectionTree}
                        role="tree"
                        tabIndex={0}
                        aria-label={`${collectionHeader || collectionsName || 'Collections'} list`}
                        aria-activedescendant={activeTreeItemId || undefined}
                        onFocus={handleTreeFocus}
                        onBlur={handleTreeBlur}
                        onKeyDown={handleTreeKeyDown}
                    >
                        {collectionWithYear.map((collections) => {
                            const isYearExpanded = getYearExpandedState(collections.year);

                            const yearTreeItemId = `${treeId}-year-${collections.year}`;

                            return (
                                <div key={`${collections.year}_year`}>
                                    {!isNaN(collections.year) && (
                                        <div
                                            id={yearTreeItemId}
                                            className={`${style.collectionYearLabel} ${shouldCollapseYears ? style.collapsibleYearLabel : ''}`}
                                            isfocused={activeTreeItemId === yearTreeItemId ? 'true' : undefined}
                                            showcaret={isYearExpanded ? 'false' : 'true'}
                                            role={shouldCollapseYears ? 'button' : undefined}
                                            aria-expanded={shouldCollapseYears ? isYearExpanded : undefined}
                                            aria-label={
                                                shouldCollapseYears
                                                    ? `${isYearExpanded ? 'Collapse' : 'Expand'} ${getYearAriaLabel(collections.year)} collections, ${
                                                          collections.items.length
                                                      } items`
                                                    : undefined
                                            }
                                            onClick={shouldCollapseYears ? () => toggleYear(collections.year) : undefined}
                                        >
                                            {getYearLabel(collections.year)}
                                            <span className={style.collectionYearCount}>({collections.items.length})</span>
                                        </div>
                                    )}
                                    {isYearExpanded && (
                                        <ul className={collectionWrapperClass}>
                                            {collections.items.map((item) => {
                                                const collectionTreeItemId = `${treeId}-collection-${item.id}`;

                                                return (
                                                    <li
                                                        id={collectionTreeItemId}
                                                        className={getCollectionItemClassName(item)}
                                                        key={item.id}
                                                        data-id={item.id}
                                                        isfocused={activeTreeItemId === collectionTreeItemId ? 'true' : undefined}
                                                        title={`${item.year}/${item.label}`}
                                                        onClick={() => {
                                                            setActiveTreeItemId(collectionTreeItemId);
                                                            collectionTreeRef.current?.focus();
                                                            onCollectionItemClick(item, collectionsName);
                                                        }}
                                                        onDoubleClick={() => onCollectionDoubleClick(item)}
                                                        onContextMenu={(e) =>
                                                            collectionItemContextMenuClick && collectionItemContextMenuClick(e, item)
                                                        }
                                                    >
                                                        <CollectionIcon isInline={true} />
                                                        <span className={style.collectionlabel}>{item.label}</span>
                                                    </li>
                                                );
                                            })}
                                        </ul>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </>
    );
};

export default FileCollectionList;
