import { Request, Response } from 'express';
import { InventoryService } from './inventory.service';
import { InventoryReturnService } from './return.service';
import { BinService } from './bin.service';
import { ApiResponse } from '../../utils/apiResponse';
import { asyncHandler } from '../../utils/asyncHandler';
import { prepareNoteMentions } from './inventory.notes';
import { extractImageFields } from '../../utils/imageGuard';
import { AppError } from '../../utils/apiError';
import { pageParams, slicePage } from '../../utils/paginate';
import { inventoryGroups, pagedInventory } from './inventory.paging';

export const getInventory = asyncHandler(async (req: Request, res: Response) => {
  const paging = pageParams(req.query);
  if (paging) {
    const { items, meta } = await pagedInventory(req.query, (req as any).user, paging);
    return ApiResponse.success(res, 200, 'Inventory items retrieved successfully', items, meta);
  }
  const data = await InventoryService.getInventory(req.query, (req as any).user);
  return ApiResponse.success(res, 200, 'Inventory items retrieved successfully', data);
});

export const getInventoryGroups = asyncHandler(async (req: Request, res: Response) => {
  const { groups, meta } = await inventoryGroups(req.query, (req as any).user, pageParams(req.query) || { page: 1, limit: 10 });
  return ApiResponse.success(res, 200, 'Inventory groups retrieved successfully', groups, meta);
});

export const getInventoryItem = asyncHandler(async (req: Request, res: Response) => {
  const data = await InventoryService.getInventoryItem(String(req.params.id), (req as any).user);
  return ApiResponse.success(res, 200, 'Inventory item retrieved successfully', data);
});

export const createInventoryItem = asyncHandler(async (req: Request, res: Response) => {
  // Every new item needs its own photo (the CSV import and design pieces go through the service, not this route).
  if (!extractImageFields(req.body).imageUrl) throw new AppError('Add a photo for this item.', 400);
  const data = await InventoryService.createInventoryItem(req.body);
  return ApiResponse.success(res, 201, 'Inventory item created successfully', data);
});

export const updateInventoryItem = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const mentions = await prepareNoteMentions(id, req.body);
  const data = await InventoryService.updateInventoryItem(id, mentions.body);
  await mentions.notify((req as any).user, data);
  return ApiResponse.success(res, 200, 'Inventory item updated successfully', data);
});

export const deleteInventoryItem = asyncHandler(async (req: Request, res: Response) => {
  await InventoryService.deleteInventoryItem(req.params.id as string);
  return ApiResponse.success(res, 200, 'Inventory item deleted successfully');
});

export const adjustStock = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const { deltaAvailable, deltaInstalled } = req.body;
  const data = await InventoryService.adjustStock(id, Number(deltaAvailable) || 0, Number(deltaInstalled) || 0);
  return ApiResponse.success(res, 200, 'Stock adjusted successfully', data);
});

export const importInventoryCsv = asyncHandler(async (req: Request, res: Response) => {
  const data = await InventoryService.importCsv(req.body?.rows || req.body);
  return ApiResponse.success(res, 201, `Imported ${data.importedCount} inventory items`, data);
});

export const getReturns = asyncHandler(async (req: Request, res: Response) => {
  const { meta, ...data } = await InventoryReturnService.getReturns(req.query as any, (req as any).user, pageParams(req.query));
  return ApiResponse.success(res, 200, 'Return records retrieved successfully', data, meta);
});

export const getExpectedReturns = asyncHandler(async (req: Request, res: Response) => {
  const data = await InventoryReturnService.getExpectedReturns((req as any).user);
  return ApiResponse.success(res, 200, 'Expected returns retrieved successfully', data);
});

export const createReturn = asyncHandler(async (req: Request, res: Response) => {
  const data = await InventoryReturnService.createReturn(req.body, (req as any).user);
  return ApiResponse.success(res, 201, 'Return processed successfully', data);
});

export const deleteNewItemReturn = asyncHandler(async (req: Request, res: Response) => {
  const data = await InventoryReturnService.deleteNewItemReturn(req.params.id as string, (req as any).user);
  return ApiResponse.success(res, 200, 'New item removed', data);
});

export const processQueueItem = asyncHandler(async (req: Request, res: Response) => {
  const data = await InventoryReturnService.processQueueItem(req.params.id as string, req.body, (req as any).user);
  return ApiResponse.success(res, 200, 'Queue item processed successfully', data);
});

export const reverseQueueDecision = asyncHandler(async (req: Request, res: Response) => {
  const data = await InventoryReturnService.reverseDecision(req.params.id as string, req.body?.reason, (req as any).user);
  return ApiResponse.success(res, 200, 'Queue decision reversed successfully', data);
});

export const getInventoryQr = asyncHandler(async (req: Request, res: Response) => {
  const { filename, buffer } = await InventoryService.getQrPng(String(req.params.id), req.query.code as string);
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  res.send(buffer);
});

export const getInventoryQrSvg = asyncHandler(async (req: Request, res: Response) => {
  const { filename, svg } = await InventoryService.getQrSvg(String(req.params.id), req.query.code as string);
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(svg);
});

export const getInventoryLabelPdf = asyncHandler(async (req: Request, res: Response) => {
  const { filename, buffer } = await InventoryService.getLabelPdf(String(req.params.id), req.query.code as string);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(buffer);
});

export const generateInventoryUnits = asyncHandler(async (req: Request, res: Response) => {
  const { count, addStock, barcodes } = req.body || {};
  const data = await InventoryService.generateUnits(String(req.params.id), Number(count), addStock === true || addStock === 'true', barcodes);
  return ApiResponse.success(res, 200, 'Unit barcodes generated successfully', data);
});

export const deleteInventoryUnits = asyncHandler(async (req: Request, res: Response) => {
  const { barcodes, removeStock } = req.body || {};
  const data = await InventoryService.deleteUnits(String(req.params.id), barcodes, removeStock === true || removeStock === 'true');
  return ApiResponse.success(res, 200, 'Unit barcodes deleted successfully', data);
});

export const getInventoryUnitHistory = asyncHandler(async (req: Request, res: Response) => {
  const data = await InventoryService.getUnitHistory(String(req.params.id), String(req.params.unit));
  return ApiResponse.success(res, 200, 'Unit history retrieved successfully', data);
});

export const updateInventoryUnit = asyncHandler(async (req: Request, res: Response) => {
  const body = { ...(req.body || {}) };
  // Field staff record a unit's condition; only staff and the warehouse may relabel it.
  if (!['Admin', 'Sign company', 'Office Manager', 'Warehouse manager'].includes((req as any).user?.role)) {
    delete body.barcode;
    delete body.customBarcode;
  }
  const data = await InventoryService.updateUnit(String(req.params.id), String(req.params.unit), body);
  return ApiResponse.success(res, 200, 'Unit updated successfully', data);
});

export const listBins = asyncHandler(async (req: Request, res: Response) => {
  const data = await BinService.list(req.query as any);
  const paging = pageParams(req.query);
  if (!paging) return ApiResponse.success(res, 200, 'BINs retrieved successfully', data);
  const { rows, meta } = slicePage(data, paging);
  return ApiResponse.success(res, 200, 'BINs retrieved successfully', rows, meta);
});

export const createBin = asyncHandler(async (req: Request, res: Response) => {
  const data = await BinService.create(req.body || {});
  return ApiResponse.success(res, 201, 'BIN created successfully', data);
});

export const setBinActive = asyncHandler(async (req: Request, res: Response) => {
  const data = await BinService.setActive(String(req.params.id), req.body?.active !== false);
  return ApiResponse.success(res, 200, 'BIN updated successfully', data);
});

export const scanBin = asyncHandler(async (req: Request, res: Response) => {
  const data = await BinService.findByScan(String(req.params.code), req.query.warehouse as string);
  return ApiResponse.success(res, 200, 'BIN found', data);
});

export const getBinLabelPdf = asyncHandler(async (req: Request, res: Response) => {
  const { filename, buffer } = await BinService.labelPdf(String(req.params.id));
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(buffer);
});

export const changeHomeBin = asyncHandler(async (req: Request, res: Response) => {
  const data = await BinService.changeHomeBin(String(req.params.id), req.body || {}, (req as any).user);
  return ApiResponse.success(res, 200, 'Home BIN saved', data);
});

export const checkInReturn = asyncHandler(async (req: Request, res: Response) => {
  const data = await BinService.checkInReturn(String(req.params.id), req.body || {}, (req as any).user);
  return ApiResponse.success(res, 200, 'Return checked in to its shelf', data);
});
