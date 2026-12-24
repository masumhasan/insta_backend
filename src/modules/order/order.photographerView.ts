import { getPhotographerSettings } from '../ops/ops.fieldSettings';

/** Settings > Photographer > Portal Settings: "Show agent name" off hides the agent from a photographer's order views. */
export async function photographerView<T extends Record<string, any>>(rows: T[], user: any): Promise<T[]> {
  if (user?.role !== 'Photographer' || (await getPhotographerSettings()).showAgentName) return rows;
  return rows.map((r) => ({ ...r, agent: '', agentImage: '', agentId: '' }));
}
