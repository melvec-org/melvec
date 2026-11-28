import React, { useEffect, useMemo, useState } from 'react';
import formStyles from '__styles/forms.css';
import Button from '__components/core-components/button/Button';
import Modal, { ModalActionFooter } from '__components/core-components/modal/Modal';
import { getDateParts, getDaysInMonth, getRange } from '__utils/timeUtils';
import keyCodes from '__constants/keyCodes';
import responseStatus from '__constants/responseStatus';
import { showGlobalNotification } from '__contexts/AppNotificationContext';

const DateSelect = ({ label, value, initialValue, values, onChange }) => {
    const isChanged = value !== initialValue;

    return (
        <div className={formStyles.formInputWrapper}>
            <label className={formStyles.formInputLabel}>{label}</label>
            <select
                className={`${formStyles.formSelectBox} ${isChanged ? formStyles.formSelectBoxChanged : ''}`}
                value={value}
                onChange={(event) => onChange(Number(event.target.value))}
            >
                {values.map((selectValue) => (
                    <option key={selectValue} value={selectValue}>
                        {selectValue.toString().padStart(2, '0')}
                    </option>
                ))}
            </select>
        </div>
    );
};

const DateEditForm = ({ birthdateMs, onDateEditDone, onCancel, isUpdating }) => {
    const initialDateParts = useMemo(() => getDateParts(birthdateMs), [birthdateMs]);
    const [dateParts, setDateParts] = useState(initialDateParts);

    const currentYear = new Date().getUTCFullYear();
    const yearValues = getRange(currentYear - 100, currentYear + 10);
    const monthValues = getRange(1, 12);
    const dayValues = getRange(1, getDaysInMonth(dateParts.year, dateParts.month));
    const hourValues = getRange(0, 23);
    const minuteValues = getRange(0, 59);
    const secondValues = getRange(0, 59);

    const selectedDateMs = Date.UTC(dateParts.year, dateParts.month - 1, dateParts.day, dateParts.hour, dateParts.minute, dateParts.second);
    const isYearChanged = dateParts.year !== initialDateParts.year;

    const confirmDateChange = () => {
        if (
            isYearChanged &&
            !window.confirm(
                `Changing the year will move this media to the same named collection in ${dateParts.year}. Do you want to continue?`,
            )
        ) {
            return;
        }

        onDateEditDone(selectedDateMs);
    };

    const updateDatePart = (key, value) => {
        setDateParts((currentDateParts) => {
            const updatedDateParts = {
                ...currentDateParts,
                [key]: value,
            };
            const maxDay = getDaysInMonth(updatedDateParts.year, updatedDateParts.month);

            if (updatedDateParts.day > maxDay) {
                updatedDateParts.day = maxDay;
            }

            return updatedDateParts;
        });
    };

    useEffect(() => {
        setDateParts(initialDateParts);
    }, [initialDateParts]);

    return (
        <div>
            <h3>
                Change the file created date from <em>"{new Date(birthdateMs).toUTCString()}"</em>
            </h3>
            <div className={formStyles.formSection}>
                <div className={formStyles.dateSelectiors}>
                    <DateSelect
                        label="Year"
                        value={dateParts.year}
                        initialValue={initialDateParts.year}
                        values={yearValues}
                        onChange={(value) => updateDatePart('year', value)}
                    />
                    <DateSelect
                        label="Month"
                        value={dateParts.month}
                        initialValue={initialDateParts.month}
                        values={monthValues}
                        onChange={(value) => updateDatePart('month', value)}
                    />
                    <DateSelect
                        label="Day"
                        value={dateParts.day}
                        initialValue={initialDateParts.day}
                        values={dayValues}
                        onChange={(value) => updateDatePart('day', value)}
                    />
                    <DateSelect
                        label="HH"
                        value={dateParts.hour}
                        initialValue={initialDateParts.hour}
                        values={hourValues}
                        onChange={(value) => updateDatePart('hour', value)}
                    />
                    <DateSelect
                        label="MM"
                        value={dateParts.minute}
                        initialValue={initialDateParts.minute}
                        values={minuteValues}
                        onChange={(value) => updateDatePart('minute', value)}
                    />
                    <DateSelect
                        label="SS"
                        value={dateParts.second}
                        initialValue={initialDateParts.second}
                        values={secondValues}
                        onChange={(value) => updateDatePart('second', value)}
                    />
                </div>
                <p>{new Date(selectedDateMs).toUTCString()}</p>
            </div>

            <ModalActionFooter>
                <Button onClick={onCancel} disabled={isUpdating}>
                    Cancel
                </Button>
                <span className="ml10">
                    {selectedDateMs !== birthdateMs && (
                        <Button type="primaryBtn" onClick={confirmDateChange} disabled={isUpdating} processing={isUpdating}>
                            Change
                        </Button>
                    )}
                </span>
            </ModalActionFooter>
        </div>
    );
};

const EditableDate = ({ birthdateMs, mediaType, mediaId, onDateChange }) => {
    const [isDateEditorOpen, setIsDateEditorOpen] = useState(false);
    const [fileCreatedDateMs, setFileCreatedDateMs] = useState(birthdateMs);
    const [isUpdating, setIsUpdating] = useState(false);

    const openDateEditor = () => {
        setIsDateEditorOpen(true);
    };

    const onDateKeyDown = (event) => {
        if (event.key === keyCodes.ENTER || event.key === keyCodes.SPACE) {
            event.preventDefault();
            openDateEditor();
        }
    };

    const onDateEditDone = (newDateMs) => {
        const currentYear = new Date(fileCreatedDateMs).getUTCFullYear();
        const changedYear = new Date(newDateMs).getUTCFullYear();
        const isYearChanged = currentYear !== changedYear;

        setIsUpdating(true);
        window.api.updateMediaContentCreationTime(mediaType, mediaId, newDateMs).then((response) => {
            setIsUpdating(false);

            if (response.status === responseStatus.SUCCESS) {
                setFileCreatedDateMs(newDateMs);
                setIsDateEditorOpen(false);
                showGlobalNotification('File creation date updated successfully.');

                if (onDateChange) {
                    onDateChange(newDateMs, isYearChanged);
                }
            } else {
                alert(response.message || 'Failed to update file creation date.', true);
            }
        });
    };

    useEffect(() => {
        setFileCreatedDateMs(birthdateMs);
    }, [birthdateMs]);

    return (
        <>
            <span title="Click to edit this file created date" onClick={openDateEditor} onKeyDown={onDateKeyDown} tabIndex={0}>
                {new Date(fileCreatedDateMs).toUTCString()}
            </span>
            {isDateEditorOpen && (
                <Modal isOpen={isDateEditorOpen} onClose={() => setIsDateEditorOpen(false)}>
                    <DateEditForm
                        birthdateMs={fileCreatedDateMs}
                        onDateEditDone={onDateEditDone}
                        onCancel={() => setIsDateEditorOpen(false)}
                        isUpdating={isUpdating}
                    />
                </Modal>
            )}
        </>
    );
};

export default EditableDate;
