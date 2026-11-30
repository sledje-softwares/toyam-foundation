// GENERATED from config/assist-limits.yaml by `npm run seed:templates -w services/intake`; do not edit.
// `npm run seed:check -w services/intake` fails when it is out of date. Redeploy report-assist after a change.
import type { AssistLimits } from './limits.ts';

export const ASSIST_LIMITS: Pick<AssistLimits, 'actions'> = {
  actions: {
    format: {
      per_user_per_minute: 20,
      per_user_per_day: 400,
      max_input_chars: 8000,
      role_overrides: {
        orchestrator: {
          per_user_per_day: 600
        }
      }
    },
    draft: {
      per_user_per_minute: 2,
      per_user_per_day: 30,
      per_case_per_day: 10,
      max_input_chars: 360000
    },
    name_match: {
      per_user_per_minute: 10,
      per_user_per_day: 200,
      max_input_chars: 8000
    },
    crosscheck: {
      per_user_per_minute: 10,
      per_user_per_day: 1000
    }
  }
};

/** Effective caps: {"format":8000,"draft":360000,"name_match":8000} */
