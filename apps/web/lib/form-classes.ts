/**
 * Touch sizing for forms built from components/ui: below sm the text controls and buttons are 44 px tall with 16 px text
 * (no iOS zoom on focus); from sm up they keep the compact desktop size.
 * TODO(foundation): drop once components/ui controls are 44 px on touch themselves.
 */
export const TOUCH_FORM =
  "[&_input:not([type=radio]):not([type=checkbox]):not([type=hidden])]:h-11 [&_input:not([type=radio]):not([type=checkbox])]:text-base [&_select]:h-11 [&_select]:text-base [&_textarea]:text-base [&_button]:min-h-11 [&_a[class*=inline-flex]]:min-h-11 " +
  "sm:[&_input:not([type=radio]):not([type=checkbox]):not([type=hidden])]:h-9 sm:[&_input:not([type=radio]):not([type=checkbox])]:text-sm sm:[&_select]:h-9 sm:[&_select]:text-sm sm:[&_textarea]:text-sm sm:[&_button]:min-h-9 sm:[&_a[class*=inline-flex]]:min-h-9";
