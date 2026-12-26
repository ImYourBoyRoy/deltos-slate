import type { OpenedDocument } from './types';

export type Tab = OpenedDocument & {
  dirty: boolean;
  savedSource: string;
  renderedSource: string;
  contentRevision: number;
  renderedRevision: number;
};
