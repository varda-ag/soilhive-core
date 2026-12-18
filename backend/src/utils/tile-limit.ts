import pLimit from 'p-limit';
import { getTilesConcurrency } from './utils';

// Every tile request on this node shares it, Soil Index and Filter Layer tiles alike: a fast pan fires
// dozens of tile requests at once, which would otherwise take that many connections from the pool the
// rest of the API draws on.
export const tileLimit = pLimit(getTilesConcurrency());
