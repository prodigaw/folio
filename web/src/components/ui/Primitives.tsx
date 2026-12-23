/*
 * Folio "Meridian" UI primitives — barrel re-export.
 * All colors flow through semantic CSS tokens (see styles/index.css).
 * Market up/down tokens and system status tokens are never mixed.
 */
export {
  hasOpenOverlay,
  pushOverlayToken,
  popOverlayToken,
  isTopOverlayToken,
  acquireBodyScrollLock,
  releaseBodyScrollLock,
  useDialogOverlay,
} from './primitives/overlayCore';
export {
  type ButtonProps,
  Button,
  IconButton,
  Badge,
  DeltaPill,
  PriceTick,
  AnimatedNumber,
  Range52WBar,
} from './primitives/actions';
export {
  SegmentedControl,
  type SelectOption,
  SelectPopover,
  Switch,
  SearchInput,
} from './primitives/controls';
export {
  Card,
  StatTile,
  MetricCard,
  SectionHeader,
  EmptyState,
  QueryErrorPanel,
  AlertBanner,
  ProgressBar,
  Skeleton,
  type PageTabOption,
  type PageHeaderMetric,
  PageHeaderCard,
} from './primitives/surfaces';
export { Modal, Drawer, ToastHost, ConfirmDialogHost } from './primitives/dialogs';
