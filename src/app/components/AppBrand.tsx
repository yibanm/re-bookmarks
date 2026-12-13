import { Link } from "react-router";

export const PRODUCT_NAME = "richkobe Bookmarks";

export function AppBrand({ linkHome = true }: { linkHome?: boolean }) {
  const brand = <>
    <img className="remarks-brand__mark" src="../icons/icon128.png" alt="" />
    <strong>{PRODUCT_NAME}</strong>
  </>;

  return linkHome
    ? <Link to="/home" className="remarks-brand" aria-label={`${PRODUCT_NAME} 首页`}>{brand}</Link>
    : <span className="remarks-brand">{brand}</span>;
}
