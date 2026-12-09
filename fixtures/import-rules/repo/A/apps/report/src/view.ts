import type { Row } from '../../../libs/db/types';

export const show = (r: Row): string => String(r.id);
