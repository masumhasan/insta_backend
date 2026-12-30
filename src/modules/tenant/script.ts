import { DEFAULT_COMPANY, setScriptCompany } from './context';

/** Imported by seeds and test scripts: they have no request, so they work on the first sign company. */
setScriptCompany(DEFAULT_COMPANY);
