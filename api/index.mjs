// Vercel entry point: every /api request lands here. Other hosts run backend/src/server.js instead.
import { createApp } from '../backend/src/app.js';

export default createApp();
