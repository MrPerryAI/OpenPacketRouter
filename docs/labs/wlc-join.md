# Join a lightweight access point

Open **LAP1 → Controller**. LAP1 is set to find WLC1 at `10.55.0.2`. Play the lab, then use the **AP join** filter in Simulation to inspect the request and response. On **WLC1 → Wireless**, check that LAP1 appears in the access-point table.

The script unplugs the controller, waits for LAP1 to miss three echo replies, then plugs the controller back in. Watch LAP1 lose the controller and rejoin it. You can also try this yourself by selecting the controller cable and choosing **Unplug**.

Try replacing the controller address with `10.55.0.9`. Compare the AP's state and the recorded traffic before and after you restore the correct address.

## On a device console

```console
LAP1> enable
LAP1> show controller
WLC1> enable
WLC1> show wlc aps
```
