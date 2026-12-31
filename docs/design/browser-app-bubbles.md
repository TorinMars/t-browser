# T-Browser: the bubble layer, page info, the bookmark bubble, tab search, the address suggestions and the folder tree

Items 5 to 8 of [chrome-parity.md](chrome-parity.md): boxes that lie over the page, as in Chrome. The layer, page info and the bookmark
bubble were built in v3.4.0, tab search and the suggestions in v3.5.0, the folder tree of the bookmarks bar in v3.12.0. The permission gate's
overlay, the precedent, is in [browser-app-engine-connection.md](browser-app-engine-connection.md).

## Why a layer

A window's own page (tab strip, toolbar, bookmarks bar) lies under the tabs' views, so nothing it draws can lie over a web page. A bubble is
drawn by a `WebContentsView` of its own above the page.

## The layer as built

- **Module** `main/bubbles.js`, one view per window, made when the first bubble opens there: the app's own page `ui/dist/bubble.html`
  (`ui/bubble-entry.jsx`, `ui/BubblePage.jsx`) with `main/bubble-preload.js`; sandboxed, context isolated, no Node, transparent, it never
  navigates and opens no window.
- **One at a time.** Opening a bubble closes the other one. A kind (`pageInfo`, `bookmark`, `tabSearch`, `suggestions`, `bookmarkTree`) has its width and side in `KINDS`, its
  data in `gather()` and its screen in `SCREENS` of `BubblePage.jsx`. What differs between the kinds in opening and closing is a property of
  the kind in `KINDS`: `ofTab` (it is about the tab in front, so a change of that tab closes it), `holdsKeyboard` (tabs that change under it
  leave the keyboard in it), `takesFocus` (it gets the keyboard when shown), `closeOnBlur`, `closeWithWindow`, `fromPage` (the window's page
  hands over what it shows and closes it), `flush` (it hangs from its anchor with no gap) and `coversBelow` (the view covers the window below
  the anchor and the page places the box).
- **Opening.** The window's page asks with the kind and the rectangle of its button. The view is added invisible with all the room below the
  button, the page draws the box and reports its natural height, and only then is the view shown and given the keyboard.
- **Place** (`computeBounds`): 4 px under the button; page info with its left edge on the button's, the bookmark bubble with its right edge on
  it; 350 px wide with 12 px of transparent room around for the shadow; kept inside the window. A box taller than the room scrolls.
- **Stacking.** Above the page, a crash cover and the gate's overlay (`tabs.setBubbleView`); `layout()` does not size it.
- **Closing.** Escape; the close button; the bubble loses the focus or the transparent room around it is pressed (a click outside); the button
  is pressed again; for a kind of the tab in front, another tab comes to the front, the tab closes or goes to another address; the window loses the focus, is resized or
  moved, enters or leaves full screen, or closes. The window's page is told (`bubble` command), so the button looks pressed. After Escape,
  Done, Remove and the close button the keyboard goes back to the page. Tab stays inside the box.
- **Who may ask.** `bubble:open` answers the main frame of a window's page; `bubble:state`, `size` and `draft` the main frame of a bubble view
  of a known window. A bubble gets only the data of its own kind for the tab in front of its window. The other requests it makes are taken for
  what it shows and nothing else: `bookmarks:update`, `move` and `remove` for its bookmark, `site:set` and `remove` for its site,
  `chrome:site-settings` for its site.
- **Not a tab.** Agent sessions, the recorder and the extension host see only the tabs of a window, so they never see a bubble. A session
  holding the tab does not stop the person from opening one, or from changing the site's permissions in it.
- **Private windows** have their own view, marked as private so nothing of it is recorded. It reads the private session's cookies and the
  permission answers kept in memory for it; nothing it shows is written to the profile.

## Page info (the lock)

For `http` and `https` pages. The lock of the browser's other pages does what it did (the site settings; the "File" chip cannot be pressed).
An `http` page shows "Not secure" in words beside the warning sign.

- The host and a close button.
- The connection: secure (https), not secure (http), or a certificate problem (the tab's `certificateError`). While the certificate warning
  itself is shown, the bubble says only that the certificate could not be checked: nobody has chosen to open the site yet.
- **Permissions**: each permission of the site with a saved answer (names as on the Site settings page), with Ask, Allow or Block, and "Reset
  permissions". A row set to Ask stays until the bubble is opened again. A change also ends what was allowed "this time".
- **Cookies and site data**: the number of cookies the tab's own session would send to the address. No names, no values.
- **Site settings**: opens the Site settings page at the site. Not in a private window, where that page would show the profile's answers.

## The bookmark bubble (the star, Cmd+D)

- On a page that is not bookmarked the bookmark is added to the bookmarks bar at once and the bubble says "Bookmark added"; on a bookmarked
  page it says "Edit bookmark". With several bookmarks of one address it edits the one `bookmarks:state` names. A press of the filled star no
  longer removes: that is "Remove".
- **Name** (selected) and **Folder** (every folder, indented by depth). Done or Return save. A click outside, or anything else that closes the
  bubble, saves too; Escape does not (a bookmark just added stays). While typing, the fields are only told to the main process (`bubble:draft`),
  which keeps them in memory; the store, and with it the engine, is written once.
- Cmd+D is the menu's action in the main process: it adds the bookmark and asks the window's page (`bookmarkBubble` command) to open the bubble
  at the star, which alone knows where that is.

## Tab search (Shift+Cmd+A)

Opened by the button at the right end of the tab strip ("Search tabs", always shown; it replaces the list button that appeared when the tabs did
not fit) and by Window > "Search Tabs…", which asks the window's page (`searchTabs` command) to open the bubble at the button. 380 px wide, its
right edge on the button's.

- **Content** (`main/tab-search.js`): a search field with the keyboard; "Open tabs", the tabs of this window in the order of the strip and then
  those of the other windows of the same kind, each with its icon or first letter, title, host (and "Window 2" for another window), a sound mark,
  the agent mark and, on the highlighted row, a close button; then "Recently closed", up to five entries of the closed-tab list with how long ago
  and the stored icon of the site. For each open tab the bubble gets its id, window id, title, address, icon address and those flags, nothing else.
- **Typing** filters both lists by title and address (case ignored, every typed word must match). "No tabs match" when nothing is left.
- **Keys.** Up and Down move the highlight (it wraps), Return or a click goes to the tab (its window comes to the front) or reopens the closed
  one, Escape closes. The close button of a row closes that tab, with the page's question about unsaved changes when it has one.
- **Staying open.** A tab that opens, closes or comes to the front does not close the list, and the list follows the tabs' changes of every
  window of its kind. While it is open `tabs.js` moves no keyboard focus on a tab change (`setBubbleView(view, { keepsKeyboard: true })`), and
  a lost focus is judged one turn later, so that a focus a tab change took is given back instead of counting as a click elsewhere.
- **Private windows.** A private window lists only the tabs of private windows and has no "Recently closed". A normal window's list never
  contains, counts or refreshes for a private tab.
- **Requests** (`bubble:tab-go`, `tab-close`, `tab-reopen`) are taken only from the view that shows the list, and only for windows of its kind.

## The address suggestions

The list of the address field lies over the page, as wide as the field and directly under it with the lower corners rounded; the page stays
visible around and under it. Before v3.5.0 the page in front was hidden while the list was open.

- **The window's page keeps everything else** (`Toolbar.jsx`): asking for the rows, the completion, Up, Down, Return, Escape and Tab, the input
  method. It hands the rows and the highlight to the bubble whenever they change (`bubble:rows`), and no rows when the list closes. The rows are
  drawn by `SuggestionRows.jsx`; the main process adds the stored site icon to bookmark and history rows. The New Tab page's own list stays inside that page.
- **No keyboard.** The bubble is shown without the focus (`takesFocus`), its view does not take it on loading (`focusOnNavigation: false`), and
  losing the focus or a window event does not close it (`closeOnBlur`, `closeWithWindow`): it closes when the window's page says so (the field
  lost the focus, Escape, a navigation started). Rows that arrive late do not replace a bubble that has the keyboard.
- **A press picks** (`bubble:pick`). The press takes the focus from the field, which closes the list, so the row picks at the press, and the main
  process accepts a pick for half a second (`PICK_MS`) after the list closed. It takes only an address of the rows shown last, loads it in the
  tab that was in front when they were shown, gives that page the keyboard and tells the field to let go.
- **The pointer** over a row highlights it (`bubble:hover`, `suggestionHover` command), so the arrow keys go on from there.
- A private window's list works the same; the search engine's suggestions stay off there.

## The folder tree

A folder of the bookmarks bar, "Other bookmarks" and the "»" button (its hidden items) open a tree over the page as soon as the pointer is on
them. A native macOS menu could not do that: it is modal, so the pointer could not switch between folders.

- **Parts.** `main/bookmark-tree.js` (the data, pure), the `treeEnter`, `treeLeave`, `treePointer`, `treeOpen` and `treeOpenAll` of
  `main/bubbles.js`, `ui/BookmarkTree.jsx` (the columns). The window's page (`BookmarksBar.jsx`) only says which button the pointer is on.
- **View.** It starts at the lower edge of the button (no gap) and covers the rest of the window, transparent, so a press beside the columns is a
  click outside and is not passed to the page. While it is open the page under it gets no pointer.
- **Opening.** 150 ms after the pointer came to rest on the button, only in the focused window and not over a bubble that has the keyboard. While
  a tree is open another of these buttons switches at once, and a bookmark of the bar closes it. A press opens at once; a press on the button
  of the open tree leaves it open (not "press again closes", as the other bubbles do).
- **Keyboard.** Opening by the pointer does not take it. Opened from the keyboard (Return or Space on the button) the tree has it: Up, Down,
  Right, Left, Return. Escape closes, also while the page or the address field has the keyboard (the main process takes that key).
- **Closing.** The pointer on neither the button nor a column for 300 ms. The two are different pages, so the main process holds both flags and
  the timer. Also: Escape; a press beside the columns or elsewhere in the window; another tab in front, the tab closing or going to another
  address; the window losing the focus, being resized, moved or made full screen; the bookmarks bar being hidden.
- **Columns** are 260 px wide with 26 px rows. A folder's column starts with "Open All (N)" (at most 100 background tabs) and a divider, or
  shows "(empty)"; folders deeper than 10 levels show nothing. A folder row opens its column after the pointer rested 150 ms; another row closes
  or replaces an open column only after 300 ms, so that a slant way to it is forgiven. A column goes to the left when there is no room on the
  right, is no higher than the window and scrolls. Long titles are cut and have a tooltip.
- **Rows.** A press opens the bookmark in the tab in front; with Cmd or Ctrl, or with the middle button, in a background tab; each closes the
  tree. A right press shows the native menu of the item ([browser-app-data.md](browser-app-data.md), "Bookmarks bar"), and the tree stays while that menu
  is open. A change of the bookmarks refreshes the tree, which closes when its folder is gone.
- Private windows have the same tree.

## Tests

`test/browser-app-bookmark-tree.test.js` and `browser-app-bookmark-tree-electron.test.js` (the folder tree),
`test/browser-app-bubbles.test.js` (the bounds, opening and closing, the sender checks, the data of each kind, the requests of other modules),
`test/browser-app-tab-search.test.js` and `browser-app-private.test.js` (the rows, their order, the filter, what a private window changes),
`test/browser-app-ui-browser.test.js` (the built pages: the lock, the star, both bubbles, Chinese) and
`test/browser-app-bubbles-electron.test.js` (the real app).

## Not done

- The folder tree has no drag and drop, and no type-ahead.
- A press in the transparent room beside or under the suggestions does not reach what lies behind it.
- The address field's lower corners stay rounded while the list is open.
- Tab search has no preview of a tab and no icons for closed tabs; tabs of agent sessions are closed from it as from the strip.
- The permissions have no icons of their own.
- A reload of the same address leaves a bubble open.
- To be checked by a person: the shadow and the corners, the native choice lists over the view, where the keyboard goes when a bubble closes,
  and a click in the page, in the window's own page and in another program; typing fast in the address field, the input method for Chinese
  and a click on a suggestion; the folder tree under a real pointer: the delays, the way into a sub-folder, the right click menu, the
  keyboard after it closes.
