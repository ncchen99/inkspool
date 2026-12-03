import type { SVGProps } from "react";

/** Authored icon set: 24px grid, 1.5px stroke, round caps. One family, one weight. */
type P = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 20, children, ...rest }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...rest}>
      {children}
    </svg>
  );
}

export const IconUpload = (p: P) => (<Svg {...p}><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5" /><path d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15" /></Svg>);
export const IconAudio = (p: P) => (<Svg {...p}><circle cx="7.5" cy="12" r="3.5" /><circle cx="16.5" cy="12" r="3.5" /><path d="M7.5 8.5h9M7.5 12h.01M16.5 12h.01" /></Svg>);
export const IconSlides = (p: P) => (<Svg {...p}><rect x="3.5" y="4.5" width="17" height="11.5" rx="1.5" /><path d="M12 16v3.5M8.5 19.5h7M7 8.5h6M7 11.5h9" /></Svg>);
export const IconImage = (p: P) => (<Svg {...p}><rect x="3.5" y="4.5" width="17" height="15" rx="1.5" /><circle cx="9" cy="9.5" r="1.6" /><path d="m4 17 5-4.5 3.5 3 3-2.5 4.5 4" /></Svg>);
export const IconClose = (p: P) => (<Svg {...p}><path d="M6 6l12 12M18 6 6 18" /></Svg>);
export const IconCheck = (p: P) => (<Svg {...p}><path d="m5 12.5 4.5 4.5L19 7.5" /></Svg>);
export const IconChevronDown = (p: P) => (<Svg {...p}><path d="m6.5 9.5 5.5 5.5 5.5-5.5" /></Svg>);
export const IconChevronRight = (p: P) => (<Svg {...p}><path d="m9.5 6.5 5.5 5.5-5.5 5.5" /></Svg>);
export const IconFolder = (p: P) => (<Svg {...p}><path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" /></Svg>);
export const IconFolderPlus = (p: P) => (<Svg {...p}><path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" /><path d="M12 11v5M9.5 13.5h5" /></Svg>);
export const IconSearch = (p: P) => (<Svg {...p}><circle cx="11" cy="11" r="6" /><path d="m19.5 19.5-4-4" /></Svg>);
export const IconDownload = (p: P) => (<Svg {...p}><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5" /><path d="M4 17v1.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V17" /></Svg>);
export const IconLink = (p: P) => (<Svg {...p}><path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" /><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" /></Svg>);
export const IconTrash = (p: P) => (<Svg {...p}><path d="M4.5 7h15M10 4h4M6.5 7l.8 11.2A2 2 0 0 0 9.3 20h5.4a2 2 0 0 0 2-1.8L17.5 7M10 11v5M14 11v5" /></Svg>);
export const IconGlobe = (p: P) => (<Svg {...p}><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.3 2.4 3.4 5.2 3.4 8.5s-1.1 6.1-3.4 8.5M12 3.5C9.7 5.9 8.6 8.7 8.6 12s1.1 6.1 3.4 8.5" /></Svg>);
export const IconMoon = (p: P) => (<Svg {...p}><path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5Z" /></Svg>);
export const IconSun = (p: P) => (<Svg {...p}><circle cx="12" cy="12" r="3.75" /><path d="M12 3v1.5M12 19.5V21M3 12h1.5M19.5 12H21M5.6 5.6l1.1 1.1M17.3 17.3l1.1 1.1M5.6 18.4l1.1-1.1M17.3 6.7l1.1-1.1" /></Svg>);
export const IconWallet = (p: P) => (<Svg {...p}><path d="M4 7.5A1.5 1.5 0 0 1 5.5 6H18v3" /><rect x="4" y="9" width="16" height="10" rx="1.5" /><path d="M16 14h.01" strokeWidth={2.2} /></Svg>);
export const IconEdit = (p: P) => (<Svg {...p}><path d="M14.5 5.5 18.5 9.5M4.5 19.5l1-4L15.8 5.2a1.4 1.4 0 0 1 2 0l1 1a1.4 1.4 0 0 1 0 2L8.5 18.5z" /></Svg>);
export const IconSparkle = (p: P) => (<Svg {...p}><path d="M12 3.5c.6 3.9 2.1 5.4 6 6-3.9.6-5.4 2.1-6 6-.6-3.9-2.1-5.4-6-6 3.9-.6 5.4-2.1 6-6Z" /><path d="M18.5 15.5c.2 1.4.8 2 2.2 2.2-1.4.2-2 .8-2.2 2.2-.2-1.4-.8-2-2.2-2.2 1.4-.2 2-.8 2.2-2.2Z" /></Svg>);
export const IconPrint = (p: P) => (<Svg {...p}><path d="M7 9V4.5h10V9" /><rect x="4" y="9" width="16" height="7.5" rx="1.5" /><path d="M7 14h10v5.5H7z" /></Svg>);
export const IconHistory = (p: P) => (<Svg {...p}><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9" /><path d="M4.5 4.5V9H9M12 8v4.5l3 2" /></Svg>);
export const IconUndo = (p: P) => (<Svg {...p}><path d="M9 14 4.5 9.5 9 5" /><path d="M4.5 9.5h9.5a5.5 5.5 0 0 1 0 11H11" /></Svg>);
export const IconRedo = (p: P) => (<Svg {...p}><path d="m15 14 4.5-4.5L15 5" /><path d="M19.5 9.5H10a5.5 5.5 0 0 0 0 11h3" /></Svg>);
export const IconPlus = (p: P) => (<Svg {...p}><path d="M12 5v14M5 12h14" /></Svg>);
export const IconCopy = (p: P) => (<Svg {...p}><rect x="8.5" y="8.5" width="11" height="11" rx="1.5" /><path d="M15.5 8.5V6A1.5 1.5 0 0 0 14 4.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" /></Svg>);
export const IconExternal = (p: P) => (<Svg {...p}><path d="M13.5 4.5h6v6M19.5 4.5l-8 8M17 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 4 18.5v-10A1.5 1.5 0 0 1 5.5 7H10" /></Svg>);
export const IconShield = (p: P) => (<Svg {...p}><path d="M12 3.5 19 6v5.5c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6z" /><path d="m9 12 2.2 2.2L15.5 10" /></Svg>);
export const IconAlert = (p: P) => (<Svg {...p}><path d="M12 4 21 19.5H3z" /><path d="M12 10v4.5M12 17h.01" /></Svg>);
export const IconInfo = (p: P) => (<Svg {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8h.01" /></Svg>);
export const IconArrowRight = (p: P) => (<Svg {...p}><path d="M4.5 12h15M14 6.5l5.5 5.5-5.5 5.5" /></Svg>);
export const IconMore = (p: P) => (<Svg {...p}><circle cx="5.5" cy="12" r="1.1" fill="currentColor" /><circle cx="12" cy="12" r="1.1" fill="currentColor" /><circle cx="18.5" cy="12" r="1.1" fill="currentColor" /></Svg>);
export const IconMenu = (p: P) => (<Svg {...p}><path d="M4 7h16M4 12h16M4 17h16" /></Svg>);
export const IconEye = (p: P) => (<Svg {...p}><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.75" /></Svg>);
export const IconDoc = (p: P) => (<Svg {...p}><path d="M6 3.5h8l4.5 4.5v12.5H6z" /><path d="M14 3.5V8h4.5M9 12h6M9 15.5h6" /></Svg>);
export const IconPackage = (p: P) => (<Svg {...p}><path d="M4 7.5 12 4l8 3.5v9L12 20l-8-3.5z" /><path d="M4 7.5 12 11l8-3.5M12 11v9" /></Svg>);
export const IconLogout = (p: P) => (<Svg {...p}><path d="M14 5.5V5A1.5 1.5 0 0 0 12.5 3.5h-7A1.5 1.5 0 0 0 4 5v14a1.5 1.5 0 0 0 1.5 1.5h7A1.5 1.5 0 0 0 14 19v-.5M10 12h10.5M17 8.5l3.5 3.5-3.5 3.5" /></Svg>);
export const IconMail = (p: P) => (<Svg {...p}><rect x="3.5" y="5.5" width="17" height="13" rx="1.5" /><path d="m4 7 8 6 8-6" /></Svg>);
export const IconBold = (p: P) => (<Svg {...p}><path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z" strokeWidth={2} /></Svg>);
export const IconItalic = (p: P) => (<Svg {...p}><path d="M14 5h-4M14 19h-4M13.5 5l-3 14" /></Svg>);
export const IconUnderline = (p: P) => (<Svg {...p}><path d="M7 4.5V11a5 5 0 0 0 10 0V4.5M5.5 20h13" /></Svg>);
export const IconStrike = (p: P) => (<Svg {...p}><path d="M4.5 12h15M16 7.5A4 3 0 0 0 12 5c-2.5 0-4 1.3-4 3s1.5 2.4 4 3M8 16.5c.5 1.6 2 2.5 4 2.5 2.5 0 4-1.3 4-3" /></Svg>);
export const IconCode = (p: P) => (<Svg {...p}><path d="m8.5 7-5 5 5 5M15.5 7l5 5-5 5" /></Svg>);
export const IconList = (p: P) => (<Svg {...p}><path d="M9.5 6.5h10M9.5 12h10M9.5 17.5h10M5 6.5h.01M5 12h.01M5 17.5h.01" strokeWidth={1.8} /></Svg>);
export const IconListNumbered = (p: P) => (<Svg {...p}><path d="M10 6.5h9.5M10 12h9.5M10 17.5h9.5M4.5 5 6 4v5M4.5 14.5a1.5 1.5 0 1 1 2.5 1.1L4.5 18.5H7" /></Svg>);
export const IconChecklist = (p: P) => (<Svg {...p}><rect x="4" y="5" width="4.5" height="4.5" rx="1" /><path d="m4.8 15.8 1.3 1.3 2.4-2.6M11.5 7.2h8.5M11.5 16h8.5" /></Svg>);
export const IconAlignLeft = (p: P) => (<Svg {...p}><path d="M4 6.5h16M4 10.5h10M4 14.5h16M4 18.5h10" /></Svg>);
export const IconAlignCenter = (p: P) => (<Svg {...p}><path d="M4 6.5h16M7 10.5h10M4 14.5h16M7 18.5h10" /></Svg>);
export const IconAlignRight = (p: P) => (<Svg {...p}><path d="M4 6.5h16M10 10.5h10M4 14.5h16M10 18.5h10" /></Svg>);
export const IconTable = (p: P) => (<Svg {...p}><rect x="3.5" y="4.5" width="17" height="15" rx="1.5" /><path d="M3.5 9.5h17M3.5 14.5h17M9.5 9.5v10M15 9.5v10" /></Svg>);
export const IconQuote = (p: P) => (<Svg {...p}><path d="M5 6.5v11M9 9h10M9 13h10M9 17h6" /></Svg>);
export const IconWidth = (p: P) => (<Svg {...p}><path d="M3.5 12h17M7 8.5 3.5 12 7 15.5M17 8.5l3.5 3.5-3.5 3.5" /></Svg>);
export const IconArrowUp = (p: P) => (<Svg {...p}><path d="M12 19.5v-15M6.5 10 12 4.5 17.5 10" /></Svg>);
export const IconArrowDown = (p: P) => (<Svg {...p}><path d="M12 4.5v15M6.5 14l5.5 5.5 5.5-5.5" /></Svg>);
export const IconHighlight = (p: P) => (<Svg {...p}><path d="m14.5 4.5 5 5-8 8H6.5v-5z" /><path d="M4 20h16" /></Svg>);
export const IconSend = (p: P) => (<Svg {...p}><path d="M5 12 3.5 4.5l17 7.5-17 7.5zM5 12h8" /></Svg>);
