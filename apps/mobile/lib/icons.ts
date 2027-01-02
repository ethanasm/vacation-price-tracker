// Every lucide icon the app uses, imported one file at a time.
//
// Metro doesn't tree-shake, so `import { X } from 'lucide-react-native'`
// ships the package's whole icon set (~1.4 MB, about 27% of the JS bundle
// before this module). Import icons from here instead; ESLint blocks any
// other lucide-react-native import. To add an icon, find its file under
// node_modules/lucide-react-native/dist/esm/icons/ (the barrel's export
// table in dist/esm/lucide-react-native.mjs maps legacy names like
// `AlertCircle` to their current file) and add a line below.
//
// Lucide sometimes renames icon files in minor releases, keeping the old
// name only as a barrel alias. If a lucide bump breaks typecheck here,
// look the export name up in that table again and point the line at the
// new file.

export type { LucideIcon, LucideProps } from 'lucide-react-native';

export { default as AlertCircle } from 'lucide-react-native/icons/circle-alert';
export { default as ArrowDown } from 'lucide-react-native/icons/arrow-down';
export { default as ArrowLeft } from 'lucide-react-native/icons/arrow-left';
export { default as ArrowLeftRight } from 'lucide-react-native/icons/arrow-left-right';
export { default as ArrowRight } from 'lucide-react-native/icons/arrow-right';
export { default as ArrowUp } from 'lucide-react-native/icons/arrow-up';
export { default as Bed } from 'lucide-react-native/icons/bed';
export { default as BedDouble } from 'lucide-react-native/icons/bed-double';
export { default as Bell } from 'lucide-react-native/icons/bell';
export { default as BellOff } from 'lucide-react-native/icons/bell-off';
export { default as Calendar } from 'lucide-react-native/icons/calendar';
export { default as CalendarX } from 'lucide-react-native/icons/calendar-x';
export { default as Check } from 'lucide-react-native/icons/check';
export { default as ChevronDown } from 'lucide-react-native/icons/chevron-down';
export { default as ChevronLeft } from 'lucide-react-native/icons/chevron-left';
export { default as ChevronRight } from 'lucide-react-native/icons/chevron-right';
export { default as ChevronUp } from 'lucide-react-native/icons/chevron-up';
export { default as CircleAlert } from 'lucide-react-native/icons/circle-alert';
export { default as Clock } from 'lucide-react-native/icons/clock';
export { default as Ellipsis } from 'lucide-react-native/icons/ellipsis';
export { default as ExternalLink } from 'lucide-react-native/icons/external-link';
export { default as EyeOff } from 'lucide-react-native/icons/eye-off';
export { default as FileText } from 'lucide-react-native/icons/file-text';
export { default as Hotel } from 'lucide-react-native/icons/hotel';
export { default as CreditCard } from 'lucide-react-native/icons/credit-card';
export { default as LogOut } from 'lucide-react-native/icons/log-out';
export { default as Mail } from 'lucide-react-native/icons/mail';
export { default as MapPin } from 'lucide-react-native/icons/map-pin';
export { default as MessageCircle } from 'lucide-react-native/icons/message-circle';
export { default as MessageSquare } from 'lucide-react-native/icons/message-square';
export { default as Minus } from 'lucide-react-native/icons/minus';
export { default as Pause } from 'lucide-react-native/icons/pause';
export { default as Pencil } from 'lucide-react-native/icons/pencil';
export { default as Plane } from 'lucide-react-native/icons/plane';
export { default as Play } from 'lucide-react-native/icons/play';
export { default as Plus } from 'lucide-react-native/icons/plus';
export { default as RefreshCw } from 'lucide-react-native/icons/refresh-cw';
export { default as RotateCw } from 'lucide-react-native/icons/rotate-cw';
export { default as Send } from 'lucide-react-native/icons/send';
export { default as Settings } from 'lucide-react-native/icons/settings';
export { default as ShieldCheck } from 'lucide-react-native/icons/shield-check';
export { default as Users } from 'lucide-react-native/icons/users';
export { default as Star } from 'lucide-react-native/icons/star';
export { default as Trash2 } from 'lucide-react-native/icons/trash';
export { default as TrendingDown } from 'lucide-react-native/icons/trending-down';
export { default as TriangleAlert } from 'lucide-react-native/icons/triangle-alert';
export { default as Undo2 } from 'lucide-react-native/icons/undo-2';
export { default as Wrench } from 'lucide-react-native/icons/wrench';
export { default as X } from 'lucide-react-native/icons/x';
