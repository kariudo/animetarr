import { ChangeDetectorRef, Component, OnInit } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Subscription } from 'rxjs';
import { ApiError, SelectedSeason } from 'src/app/models';
import { AnimetarrService } from 'src/app/services/animetarr.service';
import { SeriesData } from 'src/models/SeriesData';

@Component({
  templateUrl: './dashboard.component.html',
  styleUrls: ['./dashboard.component.scss'],
})
export class DashboardComponent implements OnInit {
  isLoading = false;
  shows: SeriesData[] = []; // mockData;
  existingSonarrSeriesIds: number[] = [];
  libraryError = '';
  private seasonRequest?: Subscription;
  mismatches: string[] = JSON.parse(localStorage.getItem('mismatches') ?? '[]');

  constructor(
    private snackBar: MatSnackBar,
    private animetarr: AnimetarrService,
    private cd: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.getSonarrSeriesIds();
  }

  get matchedShows(): SeriesData[] {
    return this.shows.filter((s) => !this.isMismatched(s));
  }

  get mismatchedShows(): SeriesData[] {
    return this.shows.filter((s) => this.isMismatched(s));
  }

  loadSchedule(season: SelectedSeason): void {
    // Set loading in UI
    this.isLoading = true;
    this.cd.detectChanges();
    this.snackBar.open('Loading data...', '');

    // Retreive season
    // A late answer for the previous season must not replace the new one.
    this.seasonRequest?.unsubscribe();
    this.seasonRequest = this.animetarr.GetSchedule(season).subscribe(
      (seriesData) => {
        console.debug(seriesData);
        this.shows = seriesData;
        this.isLoading = false;
        const failed = seriesData.filter((s) => s.matchStatus === 'error');
        if (failed.length > 0) {
          this.snackBar.open(
            `${failed.length} of ${seriesData.length} shows could not be looked up: ` +
              failed[0].matchReasons.join(' '),
            'Dismiss'
          );
        } else if (this.libraryError) {
          this.showLibraryError();
        } else {
          this.snackBar.open('Season loaded.', 'Dismiss', { duration: 3000 });
        }
      },
      (error: ApiError) => {
        // Don't leave another season's shows under the selected one.
        this.shows = [];
        this.isLoading = false;
        this.snackBar.open(`Unable to load the season: ${error.message}`, 'Dismiss');
      }
    );
  }

  isMismatched(show: SeriesData): boolean {
    return this.mismatches.some((s) => s === show.originalTitle);
  }

  getSonarrSeriesIds(): void {
    this.animetarr.GetSonarrSeriesIds().subscribe(
      (seriesIds) => {
        this.existingSonarrSeriesIds = seriesIds;
      },
      (error: ApiError) => {
        this.libraryError = error.message;
        // While a season is loading, this is shown once it has loaded.
        if (!this.isLoading) {
          this.showLibraryError();
        }
      }
    );
  }

  private showLibraryError(): void {
    this.snackBar.open(
      `Unable to check which shows are already in Sonarr: ${this.libraryError}`,
      'Dismiss'
    );
  }
}
