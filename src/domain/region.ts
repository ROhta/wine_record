import {asRecord, cleanOptionalString} from "./fieldReader.js"

/** 産地の階層。不明な層は null。 */
export interface RegionPath {
	country: string | null
	region: string | null
	subregion: string | null
	commune: string | null
}

export function regionToParts({country, region, subregion, commune}: RegionPath): string[] {
	return [country, region, subregion, commune].filter(part => part !== null)
}

export function normalizeRegion(raw: unknown): RegionPath {
	const {country, region, subregion, commune} = asRecord(raw)
	return {
		country: cleanOptionalString(country),
		region: cleanOptionalString(region),
		subregion: cleanOptionalString(subregion),
		commune: cleanOptionalString(commune),
	}
}
