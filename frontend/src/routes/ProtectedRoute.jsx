import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../contexts/AuthContext";
import { FullPageSpinner, Forbidden } from "../components/ui";

export function ProtectedRoute({ children, perms }) {
  const { status, can } = useAuth();
  const location = useLocation();
  if (status === "loading") return <FullPageSpinner />;
  if (status !== "authenticated") return <Navigate to="/login" replace state={{ from: location }} />;
  if (perms && !can(...perms)) return <Forbidden />;
  return children;
}
