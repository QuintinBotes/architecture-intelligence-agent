import { a } from '../a/index';

export const b = (): number => (Math.random() > 2 ? a() : 0);
