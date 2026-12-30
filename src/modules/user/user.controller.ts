import { Request, Response } from 'express';
import { UserService } from './user.service';
import { ApiResponse } from '../../utils/apiResponse';
import { AppError } from '../../utils/apiError';
import { asyncHandler } from '../../utils/asyncHandler';
import { isStaff } from '../../middlewares/roleGuard.middleware';
import { isSelf } from './user.policy';
import { customerStats, statsOf } from './user.stats';
import { resetUserPassword, sendUserReset } from './user.password';

const actorOf = (req: Request) => (req as any).user;

export const getUsers = asyncHandler(async (req: Request, res: Response) => {
  const result = await UserService.getUsers(req.query, actorOf(req));
  return ApiResponse.success(res, 200, 'Users retrieved successfully', result.users, result.meta);
});

export const createUser = asyncHandler(async (req: Request, res: Response) => {
  const result = await UserService.createUser(req.body, actorOf(req));
  return ApiResponse.success(res, 201, 'User created successfully', result);
});

export const updateUser = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const result = await UserService.updateUser(id, req.body, actorOf(req));
  return ApiResponse.success(res, 200, 'User updated successfully', result);
});

export const deleteUser = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  await UserService.deleteUser(id, actorOf(req));
  return ApiResponse.success(res, 200, 'User deleted successfully');
});

export const approveUser = asyncHandler(async (req: Request, res: Response) => {
  const result = await UserService.approveUser(req.params.id as string, req.body, (req as any).user);
  return ApiResponse.success(res, 200, 'User approval updated successfully', result);
});

export const requestTeamLead = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  if (!isStaff(actorOf(req)) && !isSelf(actorOf(req), id)) throw new AppError('You can only apply for yourself.', 403);
  const result = await UserService.requestTeamLead(id, req.body);
  return ApiResponse.success(res, 200, 'Team lead application submitted', result);
});

export const decideTeamLead = asyncHandler(async (req: Request, res: Response) => {
  const result = await UserService.decideTeamLead(req.params.id as string, req.body || {}, actorOf(req));
  return ApiResponse.success(res, 200, 'Team lead application updated', result);
});

export const getMyAgents = asyncHandler(async (req: Request, res: Response) => {
  return ApiResponse.success(res, 200, 'Linked agents retrieved', await UserService.getLinkedAgents(actorOf(req)));
});

/** Real order counts and averages for one agent/office (staff profile screen). */
export const getUserStats = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  return ApiResponse.success(res, 200, 'Customer stats retrieved', statsOf(await customerStats([id]), id));
});

export const addCrmNote = asyncHandler(async (req: Request, res: Response) => {
  const result = await UserService.addCrmNote(req.params.id as string, req.body, actorOf(req));
  return ApiResponse.success(res, 201, 'CRM note added successfully', result);
});

export const resetPassword = asyncHandler(async (req: Request, res: Response) => {
  const result = await resetUserPassword(req.params.id as string, req.body?.password, actorOf(req));
  return ApiResponse.success(res, 200, 'Password updated', result);
});

export const sendReset = asyncHandler(async (req: Request, res: Response) => {
  const result = await sendUserReset(req.params.id as string, actorOf(req));
  return ApiResponse.success(res, 200, result.emailed ? 'Reset email sent' : 'Email is not available; hand over the temporary password', result);
});
