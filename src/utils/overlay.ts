/**
 * Which UI surfaces count as overlays that must paint above the
 * native web view. The web view is a WebContentsView: it always
 * renders on top of the renderer, so while any of these is open the
 * view is hidden (page kept alive) and restored afterwards.
 */
export interface OverlayFlags {
  settingsOpen: boolean;
  tabModalOpen: boolean;
  tabEditOpen: boolean;
  subsectionModalOpen: boolean;
  itemModalOpen: boolean;
  channelModalOpen: boolean;
  playlistModalOpen: boolean;
  bookmarkModalOpen: boolean;
  scanOpen: boolean;
  recheckOpen: boolean;
  confirmOpen: boolean;
  coverConsentOpen: boolean;
  healthConsentOpen: boolean;
  topMenuOpen: boolean;
  sidebarMenuOpen: boolean;
  remotePopupOpen: boolean;
}

export function isOverlayOpen(flags: OverlayFlags): boolean {
  return Object.values(flags).some(Boolean);
}
