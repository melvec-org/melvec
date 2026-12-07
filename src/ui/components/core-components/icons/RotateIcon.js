import React from 'react';
import style from './icons.css';

const RotateIcon = () => {
    return (
        <span className={style.icon}>
            <svg viewBox="0 0 24 24">
                <g strokeLinecap="round" strokeLinejoin="round"></g>
                <g>
                    <path
                        fillRule="evenodd"
                        clipRule="evenodd"
                        stroke="currentColor"
                        strokeWidth="0.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M15.643 5.599 14 3.955h2c2.209 0 4 1.791 4 4h1.333c0-2.946-2.388-5.333-5.333-5.333h-2l1.679-1.679L14.737 0l-3.289 3.289 3.252 3.252.943-.943Zm-.843 5.735c0-1.178-.955-2.134-2.133-2.134H4.133C2.955 9.2 2 10.156 2 11.334v8.533C2 21.045 2.955 22 4.133 22h8.534c1.178 0 2.133-.955 2.133-2.133v-8.533Zm-2.133-1.067H4.133c-.589 0-1.066.478-1.066 1.067v8.533c0 .589.477 1.066 1.066 1.066h8.534c.589 0 1.066-.477 1.066-1.066v-8.533c0-.589-.477-1.067-1.066-1.067Z"
                    ></path>
                </g>
            </svg>
        </span>
    );
};

export default RotateIcon;
