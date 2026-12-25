import type { ReactNode } from 'react';
import type { EntityRef } from '../../api';
import type { PrivateSpace } from '../../lib/audience';
import type { Option } from '../Entity';
import type { MenuItem } from '../Menu';

/**
 * What a cell holds, and so how it reads and which editor it gets:
 * text, url, email, phone: string · number, currency, percent, rating (1 to 5): number · date, relative-date: ISO string · checkbox: boolean ·
 * select: option id · multi-select: option ids · member: member id · record: Records.
 */
export type CellType = 'text' | 'url' | 'email' | 'phone' | 'number' | 'currency' | 'percent' | 'rating' | 'date' | 'relative-date' | 'checkbox' | 'select' | 'multi-select' | 'member' | 'record';

export interface Member {
  id: string;
  name: string;
  avatar?: string;
}

export interface Records {
  items: EntityRef[];
  /** How many more there are than `items` holds. */
  more?: number;
}

export interface DataColumn {
  id: string;
  label: string;
  type: CellType;
  icon?: ReactNode;
  /** Everything in the column is private to this space, so its header says it once for all cells. */
  space?: PrivateSpace;
  width?: number;
  editable?: boolean;
  sortable?: boolean;
  /** A number that is not an amount, such as a year, so it gets no thousands separator. */
  plain?: boolean;
  /** ISO code for a currency column. */
  currency?: string;
  options?: Option[];
  members?: Member[];
  /** Finds records to link; `single` keeps one. */
  search?: (text: string) => Promise<EntityRef[]>;
  single?: boolean;
  /** Makes a record of a name that `search` did not find. */
  create?: (text: string) => Promise<EntityRef | undefined>;
  /** Draws the cell instead of its type. */
  render?: (row: DataRow) => ReactNode;
  /** Extra items at the end of the header's menu. */
  menu?: MenuItem[];
  /** Shown under the column. */
  footer?: ReactNode;
}

export interface DataRow {
  id: string;
  /** What the row is about: gives the first column its picture, name and link. */
  entity: EntityRef;
  values: Record<string, unknown>;
  /** Columns whose value here only some can see. */
  spaces?: Record<string, PrivateSpace>;
}

export interface TableSort {
  id: string;
  order: 'asc' | 'desc';
}
