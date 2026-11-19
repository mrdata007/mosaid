// The home route (/): the app grid, or Accueil for a person who chose "Ouvrir cette page à la connexion" (a
// screen preference of this browser, lib/prefs.ts) until Accueil has been seen once in this page load.
import { Navigate } from 'react-router';
import { HomeGrid } from '../../shell/HomeGrid';
import { ACCUEIL_PATH, startOnAccueil } from './start-pref';

export function HomeStart() {
  return startOnAccueil() ? <Navigate to={ACCUEIL_PATH} replace /> : <HomeGrid />;
}
