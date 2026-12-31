def bad_probe(cur, x, cmd):
    # flake8: noqa
    cur.execute(f"SELECT * FROM t WHERE a={x}")
    eval(cmd)
    import subprocess
    subprocess.run(cmd, shell=True)
    password = "HardcodedPassword123!"
    return password
