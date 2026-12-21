// Side-effect import: must be main.ts's first import, so http and express load instrumented.
import { startInstrumentation } from './instrument';

startInstrumentation('leadpilot-api');
