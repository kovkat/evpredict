# Shanghai EV trips

`data/ets_trips.csv` – Liu Y. Electric Vehicle Trip Energy Consumption Data. ETS-Data, 2023.
DOI 10.26599/ETSD.2023.9190020. 10 151 trips of private Roewe E50 cars (1080 kg, 22.4 kWh),
Shanghai, June 2015 – June 2016, one-minute sampling, aggregated per trip.

Used only to train and check the hybrid correction (`research/ved/hybrid_export.py`).
The set has no air temperature, stops or road type; see the script for how this is handled.
