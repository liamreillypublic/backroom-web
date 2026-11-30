// The screens that open on top of a tab, by kind. Each file that has one puts it here, so no
// screen needs to know which file another lives in: it just asks for `push({ kind, ... })`.
//
// A screen is a function (house, screen) returning [header, main], or null when what it was
// showing is no longer in the house.
export const pushed = {};
