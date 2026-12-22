export type LotusTheme = "light" | "dark" | "auto";

export type LotusLocale =
  | "en"
  | "es"
  | "vi"
  | "th"
  | "tl"
  | "zh"
  | "ja"
  | "ko"
  | "id"
  | "pt"
  | "ru"
  | "fr"
  | "de"
  | "hi";

export interface LotusNavLink {
  label: string;
  href: string;
  description?: string;
  external?: boolean;
  active?: boolean;
  badge?: string;
}

export interface LotusNavGroup {
  label: string;
  href?: string;
  items?: LotusNavLink[];
  external?: boolean;
  active?: boolean;
}

export interface LotusFooterColumn {
  title: string;
  links: LotusNavLink[];
}

export interface LotusTabItem {
  value: string;
  label: string;
  disabled?: boolean;
  badge?: string | number;
}

export interface LotusAccordionItem {
  value: string;
  title: string;
  content?: string;
  disabled?: boolean;
}

export interface LotusSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  group?: string;
}

export interface LotusTableColumn {
  key: string;
  label: string;
  align?: "left" | "center" | "right";
  numeric?: boolean;
  width?: string;
}
